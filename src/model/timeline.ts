import { promises as fs } from "fs";
import * as path from "path";
import * as g from "../git/git";
import type { BlobId, FileChange, Link, RepoPath, Row, RowKind, Worktree } from "../types";
import { Lru } from "../util/lru";
import { statKey } from "../util/stat";
import type { Layout } from "../workspace/locate";
import { owner } from "./blobs";
import { nameFor, originOf } from "./naming";
import type { PromptRec, StepRec } from "./rebuild";

/**
 * Build the row tree (design: One view of the workspace): the unmerged commits of linked worktrees, then session →
 * prompt → step, then the Local changes rows. A step is split into lanes: one row for its changes in all home
 * worktrees, then one row per linked worktree. Order comes from stable data (a session's first prompt, a step's first
 * edit), never from pick state.
 */

export interface Inputs {
    /** Only what a home worktree's branch reaches proves work of its repository finished. */
    layout: Layout;
    /** HEAD tree of every worktree. */
    trees: Map<string, Map<RepoPath, g.Entry>>;
    /** Main branch of each repository (common dir). */
    main: Map<string, string | undefined>;
    hideCommitsInMain: boolean;
    /** Prompts of every session, each list in time order. */
    /** Per session: its name as /resume shows it (undefined: none yet), and its prompts. */
    sessions: { title: string | undefined; prompts: PromptRec[] }[];
    isHidden(id: string): boolean;
    showHidden: boolean;
    /** Hash mode rules of a worktree for this refresh (see g.EolMode). */
    eol(worktree: string): g.Eol;
}

// --- Utilities ---

/** Immutable inputs map to immutable blobs, so these caches never go stale; each is bounded (pitfalls). */
const diskBlobs = new Lru<string, BlobId>(5_000); // path + hash mode + stat → blob (not written)
const commitFiles = new Lru<string, FileChange[]>(1_000); // commit id → changes
const reapplies = new Lru<string, boolean>(5_000); // tip + before + after → whether the change applies to the tip again

/** Blob ids of working files as git would stage them, without storing them. Missing files are left out. */
async function diskHashes(inp: Inputs, wt: Worktree, rels: string[]): Promise<Map<string, BlobId>> {
    const out = new Map<string, BlobId>(), todo: { rel: string; key: string }[] = [];
    const eol = inp.eol(wt.path);
    for (const rel of new Set(rels)) {
        const stat = await statKey(path.join(wt.path, rel));
        const key = stat && `${await eol.mode(rel)}\0${stat}`;
        const hit = key && diskBlobs.get(key);
        if (hit) out.set(rel, hit);
        else if (key) todo.push({ rel, key });
    }
    const ids = await g.hashWorking(wt.path, todo.map(t => t.rel), false, eol);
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

// --- Steps: sides to changes ---

/** `gap`: the before side is still to be resolved (see Side). `time`: fold order; `since`: the proof bound (ms). */
interface Change {
    step: StepRec; wt: Worktree; rel: string; before: BlobId | undefined; after: BlobId | undefined; disk: string | undefined;
    gap: boolean; time: number; since: number;
}

/** Map every recorded side to its worktree. A disk side that no longer exists is a deletion. */
async function changesOf(inp: Inputs): Promise<Change[]> {
    const changes: Change[] = [];
    for (const { prompts } of inp.sessions) for (const prompt of prompts) for (const step of prompt.steps) for (const [abs, [b, a]] of step.files) {
        const o = owner(inp.layout.worktrees, abs);
        if (!o || (b && "disk" in b)) continue; // a before side is always recorded
        const onDisk = !!a && "disk" in a && (await statKey(abs)) !== undefined;
        changes.push({
            step, ...o, before: b && "blob" in b ? b.blob : undefined, after: a && "blob" in a ? a.blob : undefined, disk: onDisk ? abs : undefined,
            gap: !!b && "gap" in b, time: Date.parse(step.time), since: Date.parse(step.since),
        });
    }
    return changes;
}

// --- Finished work ---

/**
 * A branch whose commits can prove work: the states its commits produced (`path\0blob`, `path\0-` for a deletion,
 * each with its newest committer time in seconds) and the tree of its tip.
 */
interface Prover { states: Map<string, number>; tip: Map<RepoPath, g.Entry> }

/**
 * Provers of each repository (common dir): its home worktree's branch, and the listed commits of each other worktree
 * of it, with that worktree's HEAD as their tip. Why: a top-down pick stages a listed commit before the steps after
 * it, while a commit that the home neither has nor lists would leave the later steps of its files without the content
 * they build on. Proofs never cross repositories: blob ids of equal content would match by path alone.
 */
async function provers(inp: Inputs, listed: Listed[], since: number): Promise<Map<string, Prover[]>> {
    const out = new Map<string, Prover[]>();
    await Promise.all([...inp.layout.homes].map(async ([repo, home]) =>
        out.set(repo, [{ states: await g.historyStates(home.path, [home.head], since), tip: inp.trees.get(home.path)! }])));
    inp.layout.worktrees.forEach((w, i) => {
        if (!w.home && listed[i]!.states.size) out.get(w.repo)?.push({ states: listed[i]!.states, tip: inp.trees.get(w.path)! });
    });
    return out;
}

/**
 * Whether a change was taken out of a tip again (reverted): it would apply to the tip cleanly and change it. A tip
 * that rewrote the change's lines makes it conflict, so later work by hand never counts as a revert.
 * Why not "the tip holds the state": the tip of a file that kept changing outside the listed steps holds none of
 * their states, and every such step would come back, conflicting.
 */
async function reverted(cwd: string, tip: BlobId | undefined, before: BlobId | undefined, after: BlobId | undefined): Promise<boolean> {
    if (tip === after) return false;
    if (after === undefined) return tip !== undefined; // a deletion is undone while the tip has the path
    if (before === undefined) return tip === undefined; // a creation is undone while the tip lacks the path
    if (tip === undefined) return false; // deleted later: nothing to apply to
    const key = `${tip} ${before} ${after}`;
    let r = reapplies.get(key);
    if (r === undefined) {
        const m = await g.mergeBlobs(cwd, tip, before, after);
        reapplies.set(key, (r = m !== undefined && m !== tip));
    }
    return r;
}

/**
 * Drop changes that are proven committed, no-ops and ignored files, and resolve the before sides of gaps.
 * A file is proven (rule 1) when a prover has a commit made at or after the step's `since` that holds it byte for byte
 * as the step left it, and the prover's tip has not reverted it; or when the HEAD of its repository's home worktree
 * holds it so, however old that commit is (a file changed and changed back, with nothing left to pick); or (rule 2)
 * when a later step of the same worktree changed it and is proven for it. Current is never proven.
 */
async function unfinished(inp: Inputs, changes: Change[], listed: Listed[]): Promise<Change[]> {
    if (!changes.length) return [];
    const bound = Math.floor(Math.min(...changes.map(c => c.since)) / 1000);
    const proofs = await provers(inp, listed, bound);
    // Disk sides: compare by their current blob.
    const disk = new Map<string, Map<string, BlobId>>();
    for (const w of inp.layout.worktrees) disk.set(w.path, await diskHashes(inp, w, changes.filter(c => c.wt === w && c.disk).map(c => c.rel)));
    const afterOf = (c: Change) => (c.disk ? disk.get(c.wt.path)!.get(c.rel) : c.after);
    // Commit times are whole seconds: a commit in the step's first second counts as newer.
    // `before` null: no revert test (see the caller). A working-file side is no stored blob to merge: any other tip
    // state counts as a revert, since the disk then holds work that the tip lacks.
    const committed = async (c: Change, before: BlobId | undefined | null, after: BlobId | undefined): Promise<boolean> => {
        const home = inp.layout.homes.get(c.wt.repo);
        if (home && inp.trees.get(home.path)!.get(c.rel)?.blob === after) return true; // undefined === undefined: absent in both
        for (const p of proofs.get(c.wt.repo) ?? []) {
            const t = p.states.get(`${c.rel}\0${after ?? "-"}`), tip = p.tip.get(c.rel)?.blob;
            if (t === undefined || t < Math.floor(c.since / 1000)) continue;
            if (before === null || (c.disk ? tip === after : !(await reverted(c.wt.path, tip, before, after)))) return true;
        }
        return false;
    };
    const head = (c: Change) => inp.trees.get(c.wt.path)!.get(c.rel)?.blob;
    /**
     * The before side of a kept gap: a state its end was built on, else null (the gap is dropped, so that a pick
     * conflicts rather than silently undoing a commit). In order:
     * 1. the end of the kept change before it, unless that is the disk, which already holds the gap's content;
     * 2. HEAD, when HEAD's state of the file was committed before the change after the gap (older than every listed
     *    step if the prover has no time for it): the gap's end, read before that change, may then hold it;
     * 3. the end of the proven change before it. A commit made later may lack the gap's content, and a pick of the
     *    gap from HEAD would take that commit out again.
     */
    const gapBase = (c: Change, prevKept: Change | undefined, prev: Change | undefined, next: Change | undefined): BlobId | undefined | null => {
        if (prevKept) return prevKept.disk ? null : prevKept.after;
        const tip = inp.trees.get(c.wt.path)!;
        const t = proofs.get(c.wt.repo)?.find(p => p.tip === tip)?.states.get(`${c.rel}\0${head(c) ?? "-"}`);
        if (t === undefined || !next || t <= Math.floor(next.time / 1000)) return head(c);
        return prev && !prev.disk ? prev.after : null;
    };

    const byFile = new Map<string, Change[]>();
    for (const c of changes) {
        if (!c.gap && afterOf(c) === c.before && !c.step.current) continue; // nothing changed
        push(byFile, `${c.wt.path}\0${c.rel}`, c);
    }
    const keep: Change[] = [];
    await Promise.all([...byFile.values()].map(async list => {
        let provenLater = false;
        const kept: Change[] = [], prevOf = new Map<Change, Change>();
        const sorted = sortBy(list, c => c.time);
        for (let i = sorted.length - 1; i >= 0; i--) {
            const c = sorted[i]!, prev = sorted[i - 1];
            if (prev) prevOf.set(c, prev);
            // A gap's before side for the revert test: the change before it, kept or not. After one that ends at the
            // disk there is none to merge with, and such a gap is dropped below anyway.
            const before = !c.gap ? c.before : !prev ? head(c) : prev.disk ? null : prev.after;
            const proven = !c.step.current && (provenLater || (await committed(c, before, afterOf(c))));
            if (proven) provenLater = true;
            else kept.push(c);
        }
        kept.reverse().forEach((c, i) => {
            if (c.gap) {
                const base = gapBase(c, kept[i - 1], prevOf.get(c), kept[i + 1]);
                if (base === null) return;
                c.before = base;
                c.gap = false;
                if (afterOf(c) === c.before) return;
            }
            keep.push(c);
        });
    }));
    const out: Change[] = [];
    for (const w of inp.layout.worktrees) {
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

function row(kind: RowKind, id: string, name: string, worktree: string | undefined, extra: Partial<Row> = {}): Row {
    return { id, kind, name, tooltip: name, origin: "claude", worktree, changes: [], children: [], editing: false, order: 0, ...extra };
}

/** File rows of a leaf (one per change). Ids hold the worktree: paths of several repositories may be equal. */
function withFiles(leaf: Row): Row {
    leaf.children = leaf.changes.map(c => row("file", `${leaf.id}|${c.worktree}|${c.path}`, path.posix.basename(c.path),
        leaf.worktree, { tooltip: path.join(c.worktree, c.path), changes: [c], origin: leaf.origin, editing: leaf.editing }));
    return leaf;
}

/**
 * Lane of a worktree's work: "" for every home worktree (one row across repositories), the path for a linked one.
 * Why separate lanes: two worktrees of one repository pick into the same index and may change the same paths.
 */
const laneOf = (wt: Worktree): string => (wt.home ? "" : wt.path);

/** Name suffix and description of linked work: its worktree, and the branch before the mark. */
const linked = (wt: Worktree) => ({ suffix: ` · ${path.basename(wt.path)}`, description: `${path.basename(wt.path)} · ${wt.branch ?? "detached"}` });

/** Longest part (code points) that a group adds in front of a merged name. */
const PART = 24;

/**
 * A group's part of a merged name: cut to PART code points, at the last space past its middle if any, plus "…".
 * Why: merged names grow with each group level; cut parts keep every level readable in a narrow view, while the
 * child's own name, which tells the rows apart, stays whole. Spread into code points keeps surrogate pairs whole.
 */
function part(name: string): string {
    const cps = [...name];
    if (cps.length <= PART) return name;
    const cut = cps.slice(0, PART - 1).join("");
    const space = cut.lastIndexOf(" ");
    return (space >= cut.length / 2 ? cut.slice(0, space) : cut).trimEnd() + "…";
}

/**
 ** Leave out hidden leaves (unless shown) and empty groups. A session or prompt with one row is replaced by it, its name in
 * front (compact folders), cut by `part`; a name that the child already starts with, or that `above` (the row the
 * group sits in) already shows, is not repeated. Why `above`: a session may take its first prompt's name. A cut name
 * is shown whole in the tooltip.
 */
function prune(inp: Inputs, rows: Row[], above?: string): Row[] {
    const out: Row[] = [];
    for (const r of rows) {
        if (r.kind === "session" || r.kind === "prompt") {
            r.children = prune(inp, r.children, r.name);
            if (!r.children.length) continue;
            if (r.children.length === 1) {
                const only = r.children[0]!;
                const p = part(r.name);
                if (only.name !== r.name && r.name !== above && !only.name.startsWith(`${p} › `)) {
                    only.name = `${p} › ${only.name}`;
                    if (p !== r.name) only.tooltip = `${r.name}\n${only.tooltip}`;
                }
                out.push(only);
                continue;
            }
            r.editing = r.children.some(c => c.editing);
        } else if (!inp.showHidden && inp.isHidden(r.id)) continue;
        out.push(r);
    }
    return out;
}

/** Listed commits of a worktree: their rows, and the states they produced (as in Prover). */
interface Listed { rows: Row[]; states: Map<string, number> }

/**
 * Unmerged commits Claude made in a linked worktree, oldest first. Commits of a home worktree or of the main worktree
 * and a person's commits are left out: the git graph already shows them, and listing them repeats the prompts they
 * were made from. Their order is their committer time, so that commits of several worktrees interleave by age.
 */
async function commitRows(inp: Inputs, wt: Worktree): Promise<Listed> {
    const states = new Map<string, number>();
    const main = inp.main.get(wt.repo);
    if (!main || wt.isMain || wt.home) return { rows: [], states };
    const list = (await g.unmergedCommits(wt.path, main, wt.head, inp.hideCommitsInMain)).filter(c => c.claude);
    const { description } = linked(wt);
    const rows = await Promise.all(list.map(async (c, i) => {
        let changes = commitFiles.get(c.sha);
        if (!changes) commitFiles.set(c.sha, (changes = await g.commitChanges(wt.path, c.sha)));
        for (const f of changes) {
            const k = `${f.path}\0${f.after ?? "-"}`;
            states.set(k, Math.max(states.get(k) ?? 0, c.time));
        }
        // Keyed by worktree too: two worktrees can share an unmerged commit (cached changes name the first one).
        return withFiles(row("commit", `c:${wt.path}:${c.sha}`, c.subject, wt.path, {
            tooltip: `${c.sha.slice(0, 10)} ${c.subject}`, origin: "claude", description,
            changes: changes.map(f => ({ ...f, worktree: wt.path })), order: -1e15 + c.time * 1000 + i,
        }));
    }));
    return { rows, states };
}

const clip = (text: string): string => (text.length > 1000 ? text.slice(0, 1000) + "…" : text);

/**
 * Step leaf of one lane: `e:` rows by their first edit's call, `u:` rows (Unrecorded changes) by their prompt.
 * `wt`: the linked worktree of the lane, undefined for the home lane.
 */
function stepRow(wt: Worktree | undefined, step: StepRec, mine: Change[]): Row {
    const files: FileChange[] = mine.map(c => ({ worktree: c.wt.path, path: c.rel, before: c.before, after: c.after, mode: "100644", ...(c.disk ? { disk: c.disk } : {}) }));
    const unrecorded = step.kind === "unrecorded";
    const l = wt && linked(wt);
    const name = (unrecorded ? "Unrecorded changes" : nameFor(step.text, undefined, mine.map(c => c.rel))) + (l?.suffix ?? "");
    const about = unrecorded ? "Changes that the recorded edits of this prompt do not explain, such as edits by hand or shell commands that record no diff." : clip(step.text);
    return withFiles(row(step.current ? "current" : "step", `${unrecorded ? "u" : "e"}:${wt ? laneOf(wt) : ""}:${step.session}:${step.id}`, name, wt?.path, {
        tooltip: [about, step.current ? "In progress: the change ends at the file on disk." : "", step.note ?? ""].filter(Boolean).join("\n\n"),
        origin: unrecorded ? "hand" : "claude", changes: files, editing: step.current, order: Date.parse(step.time),
        ...(l ? { description: l.description } : {}),
    }));
}

/**
 * Session groups, ordered by each session's first prompt; each holds prompt groups of steps, split into lanes. A
 * session is named as /resume names it, else after its first prompt with work.
 */
function sessionRows(inp: Inputs, changes: Change[]): Row[] {
    const byStep = new Map<StepRec, Change[]>();
    for (const c of changes) push(byStep, c.step, c);
    const rank = new Map(inp.layout.worktrees.map((w, i) => [w, i]));
    const rows: Row[] = [];
    for (const { title, prompts } of inp.sessions) {
        let previous: string | undefined, session: Row | undefined;
        for (const prompt of prompts) {
            const mine = prompt.steps.flatMap(s => byStep.get(s) ?? []);
            const name = nameFor(prompt.text, previous, mine.map(c => c.rel));
            previous = name;
            if (!mine.length) continue;
            // Ordered by the session's first prompt, which no pick or commit changes.
            session ??= row("session", `s:${prompt.session}`, title ?? name, undefined, { tooltip: `Session ${prompt.session}`, order: Date.parse(prompts[0]!.time) });
            const group = row("prompt", `p:${prompt.session}:${prompt.prompt}`, name, undefined, {
                tooltip: clip(prompt.text), origin: originOf(prompt.text), order: Date.parse(prompt.time),
            });
            for (const step of prompt.steps) {
                const own = byStep.get(step);
                if (!own) continue;
                // Lanes in a fixed order: the home lane, then linked worktrees in layout order. They are consecutive
                // and share the step's fold position, so a group pick applies them in this order (stable sort).
                const lanes = new Map<string, Change[]>();
                for (const c of [...own].sort((a, b) => (a.wt.home ? -1 : rank.get(a.wt)!) - (b.wt.home ? -1 : rank.get(b.wt)!))) push(lanes, laneOf(c.wt), c);
                for (const list of lanes.values()) group.children.push(stepRow(list[0]!.wt.home ? undefined : list[0]!.wt, step, list));
            }
            session.children.push(group);
        }
        if (session) rows.push(session);
    }
    return sortBy(rows, r => r.order);
}

/**
 * Local changes of a worktree: every working file that differs from what Claude's newest listed step left (or from
 * HEAD when no step touched it), in content or mode. Files whose newest step ends at the disk have nothing left over.
 */
async function localChanges(inp: Inputs, wt: Worktree, changes: Change[]): Promise<FileChange[]> {
    const [listed, tree] = await Promise.all([g.changedOnDisk(wt.path), g.readTree(wt.path, wt.head)]);
    const newest = new Map<string, Change>();
    for (const c of sortBy(changes.filter(c => c.wt === wt), c => c.time)) newest.set(c.rel, c);
    // Candidates: what git lists, and every file of Claude's newest steps. A file restored to HEAD by hand is no longer
    // listed, yet it undoes the step. Step files have passed the ignore tests already.
    const candidates = [...new Set([...listed.keys(), ...newest.keys()])];
    const refused = await unstageable(wt, candidates);
    const paths = candidates.filter(p => !refused.has(p) && !newest.get(p)?.disk);
    const disk = await diskHashes(inp, wt, paths.filter(p => newest.has(p)));
    const files: FileChange[] = [];
    for (const p of paths) {
        const abs = path.join(wt.path, p);
        const st = await fs.lstat(abs).catch(() => undefined);
        // Symlinks are not supported yet: never stage a link's target as its content. A directory (submodule, nested
        // repository or worktree) is no blob at all.
        if (st?.isSymbolicLink() || st?.isDirectory()) continue;
        const c = newest.get(p), head = tree.get(p);
        // Before: the newest step's end, else HEAD. A step keeps HEAD's mode and creates files as 100644 (stepRow).
        const base = c ? c.after : head?.blob;
        const beforeMode = head?.mode ?? (base !== undefined ? "100644" : undefined);
        if (!st && base === undefined) continue;
        // After: the mode git reports; a tracked file it does not list still has HEAD's, an untracked one its exec bit.
        const mode = !st ? beforeMode ?? "100644"
            : listed.get(p) ?? (head && !listed.has(p) ? head.mode : st.mode & 0o111 ? "100755" : "100644");
        if (c && st && disk.get(p) === base && mode === beforeMode) continue;
        files.push({ worktree: wt.path, path: p, before: base, after: undefined, mode, ...(beforeMode ? { beforeMode } : {}), ...(st ? { disk: abs } : {}) });
    }
    return files;
}

/** Local changes rows: one for all home worktrees, then one per linked worktree that has any. */
async function localRows(inp: Inputs, changes: Change[]): Promise<Row[]> {
    const wts = inp.layout.worktrees;
    const files = await Promise.all(wts.map(wt => localChanges(inp, wt, changes)));
    const home = files.filter((_, i) => wts[i]!.home).flat();
    const rows: Row[] = [];
    if (home.length) rows.push(withFiles(row("local", "l:", "Local changes", undefined, {
        origin: "hand", changes: home, order: Infinity, tooltip: "Changes in the workspace's repositories that Claude did not make.",
    })));
    wts.forEach((wt, i) => {
        if (wt.home || !files[i]!.length) return;
        const l = linked(wt);
        rows.push(withFiles(row("local", `l:${wt.path}`, `Local changes${l.suffix}`, wt.path, {
            origin: "hand", changes: files[i]!, order: Infinity, description: l.description, tooltip: "Changes in this worktree that Claude did not make.",
        })));
    });
    return rows;
}

// --- Links ---

/**
 * Link every change to the change before it of the same worktree and path, when it starts exactly where that one
 * ended (design: Earlier work found through links). Leaves in fold order: commits, steps by first edit, local
 * changes. Runs before `prune`, so hidden rows link too. One pass; a link is a pointer, not a lookup.
 */
function link(rows: Row[]): void {
    const leaves: Row[] = [];
    const walk = (r: Row): void => { if (r.kind === "session" || r.kind === "prompt") r.children.forEach(walk); else leaves.push(r); };
    rows.forEach(walk);
    const last = new Map<string, Link>(); // worktree + path → newest change so far
    for (const l of sortBy(leaves, r => r.order)) for (const c of l.changes) {
        const k = `${c.worktree}\0${c.path}`, prev = last.get(k);
        // A change that ends at the disk has no after blob to compare (and no later change of its file is listed).
        if (prev && !prev.change.disk && prev.change.after === c.before) c.from = prev;
        last.set(k, { row: l, change: c });
    }
}

export async function buildTimeline(inp: Inputs): Promise<Row[]> {
    const listed = await Promise.all(inp.layout.worktrees.map(wt => commitRows(inp, wt)));
    const changes = await unfinished(inp, await changesOf(inp), listed);
    const commits = sortBy(listed.flatMap(l => l.rows), r => r.order);
    const rows = [...commits, ...sessionRows(inp, changes), ...await localRows(inp, changes)];
    link(rows);
    return prune(inp, rows);
}
