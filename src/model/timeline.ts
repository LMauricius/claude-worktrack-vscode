import { createHash } from "crypto";
import { promises as fs } from "fs";
import * as path from "path";
import * as g from "../git/git";
import type { BlobId, FileChange, Row, RowKind, Worktree } from "../types";
import { Lru } from "../util/lru";
import { statKey } from "../util/stat";
import { nameFor, originOf } from "./naming";
import type { Side, StepRec } from "./rebuild";

/**
 * Build the row tree: per worktree its unmerged commits, then session → step, then Local changes.
 * Order comes from stable data (a session's first prompt, a step's own checkpoint), never from pick state.
 */

export interface Inputs {
    worktrees: Worktree[];
    main: string | undefined;
    hideCherryPicked: boolean;
    /** Steps of every session, each list in time order. */
    sessions: StepRec[][];
    isClosed(id: string): boolean;
    showClosed: boolean;
}

// --- Utilities ---

/** Immutable inputs map to immutable blobs, so these caches never go stale; each is bounded (pitfalls). */
const backupBlobs = new Lru<string, BlobId>(50_000); // backup copy path → blob
const contentBlobs = new Lru<string, BlobId>(5_000); // path + sha1(content) → blob
const diskBlobs = new Lru<string, BlobId>(5_000); // path + stat → blob (not written)
const commitFiles = new Lru<string, FileChange[]>(1_000); // commit id → changes

/**
 * Worktree holding an absolute path: the deepest one, since linked worktrees often live inside the main checkout.
 * Why: a session's changes are listed under the worktree of each file, not of the session's cwd.
 */
function owner(worktrees: Worktree[], abs: string): { wt: Worktree; rel: string } | undefined {
    let best: Worktree | undefined;
    for (const w of worktrees) if (abs.startsWith(w.path + path.sep) && (!best || w.path.length > best.path.length)) best = w;
    if (!best) return undefined;
    const rel = path.relative(best.path, abs).split(path.sep).join("/");
    return rel.split("/").includes(".git") ? undefined : { wt: best, rel };
}

/** Blob ids of working files as git would stage them, without storing them. Missing files are left out. */
async function diskHashes(wt: Worktree, rels: string[]): Promise<Map<string, BlobId>> {
    const out = new Map<string, BlobId>(), todo: { rel: string; key: string }[] = [];
    for (const rel of new Set(rels)) {
        const key = await statKey(path.join(wt.path, rel));
        const hit = key && diskBlobs.get(key);
        if (hit) out.set(rel, hit);
        else if (key) todo.push({ rel, key });
    }
    const ids = await g.hashWorking(wt.path, todo.map(t => t.rel), false);
    todo.forEach((t, i) => { diskBlobs.set(t.key, ids[i]!); out.set(t.rel, ids[i]!); });
    return out;
}

/**
 * Repo paths that git refuses to stage in `wt`: below a symbolic link, or inside a nested repository (a submodule, a
 * worktree or clone inside the checkout). Why: `check-ignore` and `update-index` reject them, and a lstat through the
 * link reads another file's content. Each ancestor directory is tested once.
 */
async function unstageable(wt: Worktree, rels: string[]): Promise<Set<string>> {
    const dirs = new Map<string, Promise<boolean>>();
    // A directory refuses its files when it or any ancestor is a link or holds a `.git`; the root itself does not count.
    const refuses = (dir: string): Promise<boolean> => {
        if (dir === ".") return Promise.resolve(false);
        let r = dirs.get(dir);
        if (!r) {
            const abs = path.join(wt.path, dir);
            dirs.set(dir, r = refuses(path.posix.dirname(dir)).then(async up => up
                || !!(await fs.lstat(abs).catch(() => undefined))?.isSymbolicLink()
                || (await fs.lstat(path.join(abs, ".git")).then(() => true, () => false))));
        }
        return r;
    };
    const out = new Set<string>();
    await Promise.all([...new Set(rels)].map(async rel => { if (await refuses(path.posix.dirname(rel))) out.add(rel); }));
    return out;
}

const sortBy = <T>(list: T[], key: (t: T) => number): T[] => list.sort((a, b) => key(a) - key(b));

/** Append to a list in a map of lists. */
function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
}

// --- Steps: sides to blobs ---

interface Change { step: StepRec; wt: Worktree; rel: string; before: BlobId | undefined; after: BlobId | undefined; disk: string | undefined; time: number }

/** Resolve every recorded side to a stored blob; disk sides stay disk (hashed only for comparisons). */
async function resolveSteps(inp: Inputs): Promise<Change[]> {
    const raw: { step: StepRec; wt: Worktree; rel: string; abs: string; sides: [Side, Side] }[] = [];
    for (const steps of inp.sessions) for (const step of steps) for (const [abs, sides] of step.files) {
        const o = owner(inp.worktrees, abs);
        if (o) raw.push({ step, ...o, abs, sides });
    }
    // Backups: one hash-object per (worktree, path), filtered as that path.
    const groups = new Map<string, { wt: Worktree; rel: string; files: Set<string> }>();
    for (const r of raw) for (const s of r.sides) if (s && "backup" in s && !backupBlobs.get(s.backup)) {
        const k = `${r.wt.path}\0${r.rel}`;
        if (!groups.has(k)) groups.set(k, { wt: r.wt, rel: r.rel, files: new Set() });
        groups.get(k)!.files.add(s.backup);
    }
    await Promise.all([...groups.values()].map(async gr => {
        const files = [...gr.files];
        const ids = await g.hashAs(gr.wt.path, gr.rel, files).catch(() => [] as string[]); // a vanished backup drops its group
        files.forEach((f, i) => ids[i] && backupBlobs.set(f, ids[i]!));
    }));
    const blob = async (r: (typeof raw)[number], s: Side): Promise<BlobId | undefined | null> => {
        if (s === null) return undefined;
        if ("backup" in s) return backupBlobs.get(s.backup) ?? null;
        if ("content" in s) {
            const k = `${r.rel}\0${createHash("sha1").update(s.content).digest("hex")}`;
            let id = contentBlobs.get(k);
            if (!id) contentBlobs.set(k, (id = await g.hashContent(r.wt.path, r.rel, s.content)));
            return id;
        }
        return null; // disk
    };
    const changes: Change[] = [];
    for (const r of raw) {
        const [b, a] = await Promise.all(r.sides.map(s => blob(r, s)));
        if (b === null || (a === null && !(r.sides[1] && "disk" in r.sides[1]))) continue; // unreadable backup: never guess
        const onDisk = a === null && (await statKey(r.abs)) !== undefined;
        changes.push({ step: r.step, wt: r.wt, rel: r.rel, before: b, after: a ?? undefined, disk: onDisk ? r.abs : undefined, time: Date.parse(r.step.time) });
    }
    return changes;
}

// --- Finished work ---

/**
 * Drop changes that are proven committed, no-ops and ignored files. A file is proven when a commit of a worktree's
 * branch (newer than the oldest step) or a worktree's HEAD holds it byte for byte as the step left it, or when a
 * later step of the same worktree changed it and is proven for it. Current is never proven.
 */
async function unfinished(inp: Inputs, changes: Change[]): Promise<Change[]> {
    if (!changes.length) return [];
    const since = Math.floor(Math.min(...changes.map(c => c.time)) / 1000);
    const heads = [...new Set(inp.worktrees.map(w => w.head))];
    const [history, ...trees] = await Promise.all([
        g.historyStates(inp.worktrees[0]!.path, heads, since),
        ...inp.worktrees.map(w => g.readTree(w.path, w.head)),
    ]);
    const treeOf = new Map(inp.worktrees.map((w, i) => [w.path, trees[i]!]));
    // Disk sides: compare by their current blob.
    const disk = new Map<string, Map<string, BlobId>>();
    for (const w of inp.worktrees) disk.set(w.path, await diskHashes(w, changes.filter(c => c.wt === w && c.disk).map(c => c.rel)));

    const byFile = new Map<string, Change[]>();
    for (const c of changes) {
        const after = c.disk ? disk.get(c.wt.path)!.get(c.rel) : c.after;
        if (after === c.before && !c.step.current) continue; // nothing changed
        push(byFile, `${c.wt.path}\0${c.rel}`, c);
    }
    const keep: Change[] = [];
    for (const list of byFile.values()) {
        let provenLater = false;
        for (const c of sortBy(list, c => c.time).reverse()) {
            const after = c.disk ? disk.get(c.wt.path)!.get(c.rel) : c.after;
            const head = treeOf.get(c.wt.path)!.get(c.rel)?.blob;
            const proven = !c.step.current && (provenLater || history.has(`${c.rel}\0${after ?? "-"}`) || head === after);
            if (proven) provenLater = true;
            else keep.push(c);
        }
    }
    const out: Change[] = [];
    for (const w of inp.worktrees) {
        const mine = keep.filter(c => c.wt === w);
        // Unstageable paths first: check-ignore aborts on any of them.
        const refused = await unstageable(w, mine.map(c => c.rel));
        const rest = mine.filter(c => !refused.has(c.rel));
        const skip = await g.ignored(w.path, [...new Set(rest.map(c => c.rel))]);
        out.push(...rest.filter(c => !skip.has(c.rel)));
    }
    return out;
}

// --- Rows ---

function row(kind: RowKind, id: string, name: string, worktree: string, extra: Partial<Row> = {}): Row {
    return { id, kind, name, tooltip: name, origin: "claude", worktree, changes: [], children: [], editing: false, order: 0, ...extra };
}

/** File rows of a leaf (one per change). */
function withFiles(leaf: Row): Row {
    leaf.children = leaf.changes.map(c => row("file", `${leaf.id}|${c.path}`, path.posix.basename(c.path),
        leaf.worktree, { tooltip: c.path, changes: [c], origin: leaf.origin, editing: leaf.editing }));
    return leaf;
}

/** Hide closed leaves (unless shown), empty groups; a session with one row is replaced by it (compact folders). */
function prune(inp: Inputs, rows: Row[]): Row[] {
    const out: Row[] = [];
    for (const r of rows) {
        if (r.kind === "session" || r.kind === "worktree") {
            r.children = prune(inp, r.children);
            if (!r.children.length) continue;
            if (r.kind === "session" && r.children.length === 1) {
                const only = r.children[0]!;
                if (only.name !== r.name) only.name = `${r.name} › ${only.name}`;
                out.push(only);
                continue;
            }
            r.editing = r.children.some(c => c.editing);
        } else if (!inp.showClosed && inp.isClosed(r.id)) continue;
        out.push(r);
    }
    return out;
}

/**
 * Unmerged commits Claude made in a linked worktree, oldest first. The main worktree's commits and a person's commits
 * are left out: the git graph already shows them, and listing them repeats the prompts they were made from.
 */
async function commitRows(inp: Inputs, wt: Worktree): Promise<Row[]> {
    if (!inp.main || wt.isMain) return [];
    const list = (await g.unmergedCommits(wt.path, inp.main, wt.head, inp.hideCherryPicked)).filter(c => c.claude);
    return Promise.all(list.map(async (c, i) => {
        let changes = commitFiles.get(c.sha);
        if (!changes) commitFiles.set(c.sha, (changes = await g.commitChanges(wt.path, c.sha)));
        // Keyed by worktree too: two worktrees can share an unmerged commit, and tree ids must be unique.
        return withFiles(row("commit", `c:${wt.path}:${c.sha}`, c.subject, wt.path, {
            tooltip: `${c.sha.slice(0, 10)} ${c.subject}`, origin: "claude", changes, order: -1e15 + i,
        }));
    }));
}

/** Session groups of a worktree, ordered by each session's first prompt. */
function sessionRows(inp: Inputs, wt: Worktree, changes: Change[]): Row[] {
    const byStep = new Map<StepRec, Change[]>();
    for (const c of changes) if (c.wt === wt) push(byStep, c.step, c);
    const rows: Row[] = [];
    for (const steps of inp.sessions) {
        let previous: string | undefined, session: Row | undefined;
        for (const step of steps) {
            const mine = byStep.get(step) ?? [];
            const name = nameFor(step.text, previous, mine.map(c => c.rel));
            previous = name;
            if (!mine.length) continue;
            // Ordered by the session's first prompt, which no pick or commit changes.
            session ??= row("session", `s:${wt.path}:${step.session}`, name, wt.path, { tooltip: `Session ${step.session}`, order: Date.parse(steps[0]!.time) });
            const files: FileChange[] = mine.map(c => ({ path: c.rel, before: c.before, after: c.after, mode: "100644", ...(c.disk ? { disk: c.disk } : {}) }));
            const text = step.text.length > 1000 ? step.text.slice(0, 1000) + "…" : step.text;
            session.children.push(withFiles(row(step.current ? "current" : "step", `p:${wt.path}:${step.session}:${step.prompt}`, name, wt.path, {
                tooltip: [text, step.current ? "In progress: the change ends at the file on disk." : "", step.note ?? ""].filter(Boolean).join("\n\n"),
                origin: originOf(step.text), changes: files, editing: step.current, order: Date.parse(step.time),
            })));
        }
        if (session) rows.push(session);
    }
    return sortBy(rows, r => r.order);
}

/**
 * Local changes: every working file that differs from what Claude's newest listed step left (or from HEAD when no step
 * touched it). Files whose newest step ends at the disk have nothing left over.
 */
async function localRow(wt: Worktree, changes: Change[]): Promise<Row> {
    const [listed, tree] = await Promise.all([g.changedOnDisk(wt.path), g.readTree(wt.path, wt.head)]);
    const refused = await unstageable(wt, listed);
    const paths = listed.filter(p => !refused.has(p));
    const newest = new Map<string, Change>();
    for (const c of sortBy(changes.filter(c => c.wt === wt), c => c.time)) newest.set(c.rel, c);
    const claimed = paths.filter(p => newest.has(p));
    const disk = await diskHashes(wt, claimed);
    const files: FileChange[] = [];
    for (const p of paths) {
        const c = newest.get(p);
        if (c?.disk) continue;
        const abs = path.join(wt.path, p);
        const st = await fs.lstat(abs).catch(() => undefined);
        // Symlinks are not supported yet: never stage a link's target as its content. A directory (submodule, nested
        // repository or worktree) is no blob at all.
        if (st?.isSymbolicLink() || st?.isDirectory()) continue;
        const base = c ? c.after : tree.get(p)?.blob;
        if (c && disk.get(p) === base) continue;
        if (!st && base === undefined) continue;
        const mode = tree.get(p)?.mode ?? (st && st.mode & 0o111 ? "100755" : "100644");
        files.push({ path: p, before: base, after: undefined, mode, ...(st ? { disk: abs } : {}) });
    }
    return withFiles(row("local", `l:${wt.path}`, "Local changes", wt.path, { origin: "hand", changes: files, order: Infinity, tooltip: "Changes in this worktree that Claude did not make." }));
}

export async function buildTimeline(inp: Inputs): Promise<Row[]> {
    const changes = await unfinished(inp, await resolveSteps(inp));
    const roots: Row[] = [];
    for (const wt of inp.worktrees) {
        const [commits, local] = await Promise.all([commitRows(inp, wt), localRow(wt, changes)]);
        const children = prune(inp, [...commits, ...sessionRows(inp, wt, changes), ...(local.changes.length ? [local] : [])]);
        if (wt.isMain) roots.push(...children); // the main worktree comes first in `git worktree list`
        else if (children.length) {
            const busy = children.filter(c => c.editing).length;
            roots.push(row("worktree", `w:${wt.path}`, path.basename(wt.path), wt.path, {
                tooltip: wt.path, children, editing: children.some(c => c.editing),
                description: [wt.branch ?? "detached", busy ? `${busy} busy` : ""].filter(Boolean).join(" · "),
            }));
        }
    }
    return roots;
}
