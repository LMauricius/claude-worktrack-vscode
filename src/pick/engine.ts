import * as path from "path";
import * as g from "../git/git";
import type { BlobId, FileChange, Outcome, RepoPath, Row } from "../types";
import { Lru } from "../util/lru";
import { statKey } from "../util/stat";
import type { Layout } from "../workspace/locate";

/**
 * The single pick engine. A planner turns any row into leaves and their changes; `simulateAll` folds each
 * repository's changes onto its home worktree's index entries; a pick writes every result at once. Marks call the
 * same `simulateAll` with the same indexes, so a mark always predicts its pick (convention: Marks predict the pick).
 */

/** A home worktree and its index, read once per refresh or pick. `eol` is judged against that same index. */
export interface Target { cwd: string; index: Map<RepoPath, g.Entry>; eol: g.Eol; empty: BlobId; zero: string }

export async function target(cwd: string): Promise<Target> {
    const [index, empty] = await Promise.all([g.readIndex(cwd), g.emptyBlob(cwd)]);
    return { cwd, index, eol: g.eolRules(cwd, index), empty, zero: "0".repeat(empty.length) };
}

/**
 * Pick target of every worktree (design: One view of the workspace): all worktrees of a repository map to the Target
 * of its home worktree, so grouping changes by target groups them by index.
 */
export type Targets = Map<string, Target>;

export async function targets(layout: Layout): Promise<Targets> {
    const byRepo = new Map(await Promise.all([...layout.homes].map(async ([repo, home]) => [repo, await target(home.path)] as const)));
    return new Map(layout.worktrees.flatMap(w => { const t = byRepo.get(w.repo); return t ? [[w.path, t] as const] : []; }));
}

/** Changes split by their target, in input order within each. Changes of a worktree without a target are dropped. */
export function byTarget(ts: Targets, changes: FileChange[]): Map<Target, FileChange[]> {
    const out = new Map<Target, FileChange[]>();
    for (const c of changes) {
        const t = ts.get(c.worktree);
        if (!t) continue;
        const list = out.get(t);
        if (list) list.push(c);
        else out.set(t, [c]);
    }
    return out;
}

// --- Planner ---

const LEAVES = new Set(["commit", "step", "current", "local"]);

/** Rows that hold their own changes; every other row (except files) is a group. */
export const isLeaf = (r: Row): boolean => LEAVES.has(r.kind);

/**
 * Every leaf id under a row, closed ones and the window's own commits included.
 * Why: Close, Reopen and the closed mark concern all rows of a group, not only those a pick applies.
 */
export function allLeaves(row: Row): string[] {
    return isLeaf(row) ? [row.id] : row.children.flatMap(allLeaves);
}

/**
 * Leaves a pick of `row` applies, in fold order (a stable sort: lanes of one step keep their order). Groups leave out
 * the leaves `skip` names (closed ones; for a pick also staged ones, see marks.taken). A leaf is
 * always its own pick. Commits are only listed for linked worktrees, whose branches the home worktrees lack.
 */
export function leaves(row: Row, skip: (id: string) => boolean): Row[] {
    if (isLeaf(row)) return [row];
    const out: Row[] = [];
    const walk = (r: Row) => {
        if (isLeaf(r)) {
            if (!skip(r.id)) out.push(r);
        } else r.children.forEach(walk);
    };
    walk(row);
    return out.sort((a, b) => a.order - b.order);
}

// --- Simulation ---

/** Content of a path while folding: a blob, the working file, or absent. */
type State = { blob: BlobId } | { disk: string } | null;

/** Whether a change changes its file's mode (see FileChange.beforeMode). */
const changesMode = (c: FileChange): boolean => c.beforeMode !== undefined && c.beforeMode !== c.mode;

/** Bounded caches over immutable keys (pitfalls: every cache has a limit). */
const merges = new Lru<string, BlobId | null>(5_000);
const stored = new Lru<string, BlobId>(2_000); // working file version → stored blob

/** Store a working file as the target would stage it at `path`. Memoized per file version. */
async function storeDisk(t: Target, path: RepoPath, abs: string): Promise<BlobId> {
    const mode = await t.eol.mode(path);
    const key = `${t.cwd}\0${path}\0${mode}\0${await statKey(abs)}`;
    let id = stored.get(key);
    if (!id) stored.set(key, (id = (await g.hashAs(t.cwd, path, [abs], mode))[0]!));
    return id;
}

async function merge(t: Target, ours: BlobId, base: BlobId, theirs: BlobId): Promise<BlobId | null> {
    const key = `${ours} ${base} ${theirs}`;
    let m = merges.get(key);
    if (m === undefined) merges.set(key, (m = (await g.mergeBlobs(t.cwd, ours, base, theirs)) ?? null));
    return m;
}

/**
 * Whether a tree (a commit's, or the index) holds a change: it could be taken out of it again cleanly (convention
 * of Possibly merged). Taking it out must change something, so a tree that never had the change does not hold it.
 * A working-file side is stored only when the tree has the path (a path it lacks cannot hold an edit).
 */
export async function holds(t: Target, tree: Map<RepoPath, g.Entry>, c: FileChange): Promise<boolean> {
    const entry = tree.get(c.path);
    if (entry?.conflicted) return false;
    const head = entry?.blob;
    if (!c.disk && c.after === undefined) return head === undefined; // a deletion
    if (head === undefined || (changesMode(c) && entry!.mode !== c.mode)) return false;
    const after = c.disk ? await storeDisk(t, c.path, c.disk).catch(() => null) : c.after;
    if (!after) return false;
    if (head === after || c.before === undefined) return true; // a created file is held once the tree has it
    const out = await merge(t, head, after, c.before);
    return out !== null && out !== head;
}

/**
 * `empty`: the clean fold leaves every index entry as it is, so the pick would stage nothing (Possibly merged).
 * Decided without storing working files: a working-file side counts as a change.
 */
export interface Prepared { outcome: Outcome; writes: g.IndexWrite[]; empty: boolean }

/**
 * Fold `changes` onto the index: per change, base = its before side, ours = the content so far, theirs = its after
 * side. Writes blobs, never the index. Only `prepare` computes the index writes: a mark needs the outcome alone,
 * and skipping the writes keeps it from storing every working file that a pick would stage.
 */
export async function simulate(t: Target, changes: FileChange[], prepare: boolean): Promise<Prepared> {
    const state = new Map<RepoPath, State>();
    const modes = new Map<RepoPath, string>(); // mode of each path in `state`
    const conflicts = new Set<RepoPath>();
    // A working file that vanished since the refresh cannot be staged; it counts as a conflict (rare race).
    const blobOf = async (p: RepoPath, s: { blob: BlobId } | { disk: string }) =>
        "blob" in s ? s.blob : storeDisk(t, p, s.disk).catch(() => { conflicts.add(p); return null; });
    for (const c of changes) {
        const p = c.path;
        if (conflicts.has(p)) continue;
        const entry = t.index.get(p);
        if (entry?.conflicted) { conflicts.add(p); continue; }
        const cur: State = state.has(p) ? state.get(p)! : entry ? { blob: entry.blob } : null;
        const next: State = c.disk ? { disk: c.disk } : c.after ? { blob: c.after } : null;
        // Mode, three-way like the content: a mode change applies unless the path's mode so far is a third one.
        // A path that is absent so far has no mode: a file created after a deletion gets the creation's mode.
        const curMode = cur === null ? undefined : modes.get(p) ?? entry?.mode;
        if (changesMode(c) && curMode !== undefined && curMode !== c.beforeMode && curMode !== c.mode) { conflicts.add(p); continue; }
        modes.set(p, changesMode(c) || curMode === undefined ? c.mode : curMode);
        const curBlob = cur && (await blobOf(p, cur));
        if (conflicts.has(p)) continue;
        if (curBlob === (c.before ?? null)) state.set(p, next); // fast path: the change applies as recorded
        else if (next === null || cur === null) {
            if (next !== cur) conflicts.add(p); // delete vs edit, or edit of a path the index lacks
        } else {
            const theirs = await blobOf(p, next);
            if (theirs === null) continue; // vanished (a conflict)
            if (theirs === curBlob) { state.set(p, cur); continue; } // the content holds the change; a mode change may not
            const m = await merge(t, curBlob!, c.before ?? t.empty, theirs);
            if (m === null) conflicts.add(p);
            else state.set(p, { blob: m });
        }
    }
    if (conflicts.size) return { outcome: { kind: "conflicts", files: [...conflicts].map(p => path.join(t.cwd, p)) }, writes: [], empty: false };
    const empty = [...state].every(([p, s]) => {
        const e = t.index.get(p);
        return s === null ? !e : "blob" in s && s.blob === e?.blob && modes.get(p) === e.mode;
    });
    const writes: g.IndexWrite[] = [];
    if (prepare) for (const [p, s] of state) {
        const entry = t.index.get(p);
        if (s === null) { if (entry) writes.push({ path: p, remove: true }); continue; }
        const blob = await blobOf(p, s);
        if (blob === null) return { outcome: { kind: "conflicts", files: [path.join(t.cwd, p)] }, writes: [], empty: false };
        const mode = modes.get(p)!;
        if (blob !== entry?.blob || mode !== entry.mode) writes.push({ path: p, mode, blob });
    }
    return { outcome: { kind: "clean" }, writes, empty };
}

/** The fold over every target. `parts`: the prepared result of each target; `empty`: no target would change. */
export interface Plan { outcome: Outcome; empty: boolean; parts: { t: Target; prepared: Prepared }[] }

/**
 * Split `changes` by target and simulate each (see simulate). Clean only when every target is clean; the conflicts
 * of all targets are listed together.
 */
export async function simulateAll(ts: Targets, changes: FileChange[], prepare: boolean): Promise<Plan> {
    const parts = await Promise.all([...byTarget(ts, changes)].map(async ([t, list]) => ({ t, prepared: await simulate(t, list, prepare) })));
    const files = parts.flatMap(p => (p.prepared.outcome.kind === "conflicts" ? p.prepared.outcome.files : []));
    return {
        outcome: files.length ? { kind: "conflicts", files } : { kind: "clean" },
        empty: !files.length && parts.every(p => p.prepared.empty),
        parts,
    };
}

// --- Judging ---

/**
 * Earlier rows that `ls` was made on and that the indexes lack, in fold order (design: Earlier work found through
 * links). Walks back from `start` along `from` links. A file's walk stops at a row whose after side its target's index
 * holds, at a row of `ls`, at a change already walked, or where the links end. Closed rows are passed over. A row
 * taken adds all its changes to the walk, since staging it stages all its files. Each change is walked once.
 */
function ancestry(ts: Targets, ls: Row[], start: FileChange[], isClosed: (id: string) => boolean): Row[] {
    const own = new Set(ls.map(l => l.id));
    const seen = new Set<FileChange>(), out = new Map<string, Row>();
    const todo = [...start];
    while (todo.length) {
        for (let at = todo.pop()!.from; at; at = at.change.from) {
            const { row, change } = at;
            if (own.has(row.id) || seen.has(change)) break;
            seen.add(change);
            const t = ts.get(change.worktree);
            if (!t || t.index.get(change.path)?.blob === change.after) break; // the index holds this state (or no target)
            if (isClosed(row.id)) continue; // passed over: the rows before it still count
            if (!out.has(row.id)) { out.set(row.id, row); todo.push(...row.changes); }
            break; // this change is in `todo` now, and walks on from there
        }
    }
    return [...out.values()].sort((a, b) => a.order - b.order);
}

/**
 * What a pick of `ls` does (convention: Marks predict the pick; marks and picks both call it):
 * - clean: `ls` alone folds cleanly; `plan` stages it;
 * - needs: `ls` alone conflicts, but folds cleanly after `earlier`; `plan` stages both;
 * - conflicts: both folds conflict (or nothing earlier was found); `files` of the last fold.
 */
export type Verdict =
    | { kind: "clean"; plan: Plan }
    | { kind: "needs"; plan: Plan; earlier: Row[] }
    | { kind: "conflicts"; files: string[] };

export async function judge(ts: Targets, ls: Row[], isClosed: (id: string) => boolean, prepare: boolean): Promise<Verdict> {
    const alone = await simulateAll(ts, ls.flatMap(l => l.changes), prepare);
    if (alone.outcome.kind === "clean") return { kind: "clean", plan: alone };
    // Walk only from the conflicting files; conflict paths are absolute, below each change's target.
    const files = new Set(alone.outcome.files);
    const start = ls.flatMap(l => l.changes.filter(c => { const t = ts.get(c.worktree); return t && files.has(path.join(t.cwd, c.path)); }));
    const earlier = ancestry(ts, ls, start, isClosed);
    if (!earlier.length) return { kind: "conflicts", files: alone.outcome.files };
    // Earlier rows first: a stable sort keeps them ahead of picked rows that share their fold position.
    const plan = await simulateAll(ts, [...earlier, ...ls].sort((a, b) => a.order - b.order).flatMap(l => l.changes), prepare);
    return plan.outcome.kind === "clean" ? { kind: "needs", plan, earlier } : { kind: "conflicts", files: plan.outcome.files };
}

/**
 * Key of the changes of one leaf in one target, as a pick would stage them: each file's after side, a working file
 * as the blob it is staged as. Why: a Staged mark holds only while its row still shows the change that was picked (a
 * former Current goes on to a later state). Stores working files like a pick; marks call it only for rows that carry
 * a Staged mark. undefined: a working file vanished, so the change can no longer be the picked one.
 */
export async function changeKey(t: Target, changes: FileChange[]): Promise<string | undefined> {
    try {
        const sides = await Promise.all(changes.map(async c => `${c.path}\0${c.disk ? await storeDisk(t, c.path, c.disk) : c.after ?? "-"}`));
        return sides.join("\0\0");
    } catch {
        return undefined;
    }
}

/** Write every target's prepared entries, all or none (g.writeIndexes). The caller has already confirmed any dialog. */
export function commit(plan: Plan): Promise<void> {
    return g.writeIndexes(plan.parts.map(({ t, prepared }) => ({ cwd: t.cwd, entries: prepared.writes, zero: t.zero })));
}
