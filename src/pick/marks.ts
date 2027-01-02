import type { Entry } from "../git/git";
import { allLeaves, byTarget, changeKey, holds, isLeaf, judge, leaves, type Targets } from "./engine";
import type { FileChange, Mark, RepoPath, Row, RowId } from "../types";

/**
 * Mark = color + text (convention: Marks predict the pick). The outcome comes from the pick engine itself, against
 * the indexes of the home worktrees. Priority: editing > staged > possibly merged > outcome; "Hidden" is added to the
 * text, and Staged, Possibly merged and Hidden strike the name through. Free of vscode: `view/marks.ts` shows them.
 * A group pick leaves staged and hidden leaves out, and its outcome is that of the remaining leaves.
 */

const EDITING: Mark = { text: "Editing", color: "worktrack.editing" };
const STAGED: Mark = { text: "Staged", color: "worktrack.staged", struck: true };
const MERGED: Mark = { text: "Possibly merged", color: "worktrack.possiblyMerged", struck: true };
const CLEAN: Mark = { text: "Clean", color: "worktrack.clean" };
const NEEDS: Mark = { text: "Needs earlier work", color: undefined }; // plain: no color of its own
const CONFLICTS: Mark = { text: "Conflicts", color: "worktrack.conflict" };

/**
 * Leaves a group pick skips: hidden or staged ones, as the marks of the last refresh show them. Possibly merged leaves
 * are picked: nothing proves the index holds them, and a fold of a change it does hold stages nothing.
 * A leaf that is not hidden carries the STAGED constant itself, so identity tells it apart.
 * Why the shown marks: the pick takes what the view promised; it still folds onto fresh indexes, so a mark that went
 * stale in between can only leave a row unstaged, never stage it wrongly.
 */
export const taken = (marks: Map<RowId, Mark>, isHidden: (id: RowId) => boolean) => (id: RowId): boolean => isHidden(id) || marks.get(id) === STAGED;

/**
 * `trees`: HEAD tree of every worktree. A step or Local changes row is possibly merged when, for every file, its
 * target's index (HEAD plus what is staged), the target's HEAD or the HEAD of the file's own worktree holds its change.
 * Commits never are by that test (spec); Current is Editing anyway. Any row whose pick would stage nothing is too.
 * `staged`: the Staged marks of a home worktree's index (see Store.staged).
 */
export async function computeMarks(roots: Row[], ts: Targets, isHidden: (id: RowId) => boolean, staged: (home: string) => Map<RowId, string>,
    trees: Map<string, Map<RepoPath, Entry>>): Promise<Map<RowId, Mark>> {
    const marks = new Map<RowId, Mark>();
    // A Staged mark counts only while every index the row touches holds the part that was picked into it.
    const keys = new Map<RowId, Promise<boolean>>();
    const isStaged = (l: Row): Promise<boolean> => {
        let k = keys.get(l.id);
        if (!k) {
            const parts = [...byTarget(ts, l.changes)];
            k = parts.length && parts.every(([t]) => staged(t.cwd).has(l.id))
                ? Promise.all(parts.map(async ([t, list]) => (await changeKey(t, list)) === staged(t.cwd).get(l.id))).then(r => r.every(Boolean))
                : Promise.resolve(false);
            keys.set(l.id, k);
        }
        return k;
    };
    const merged = new Map<RowId, Promise<boolean>>(); // per step, shared by the groups above it
    const isMerged = (l: Row): Promise<boolean> => {
        let m = merged.get(l.id);
        if (!m) {
            const held = async (c: FileChange) => {
                const t = ts.get(c.worktree);
                if (!t) return false;
                for (const h of [t.index, trees.get(t.cwd)!, trees.get(c.worktree)!]) if (await holds(t, h, c)) return true;
                return false;
            };
            m = l.kind !== "step" && l.kind !== "local" ? Promise.resolve(false)
                : Promise.all(l.changes.map(held)).then(r => r.every(Boolean));
            merged.set(l.id, m);
        }
        return m;
    };
    const visit = async (r: Row): Promise<void> => {
        if (r.kind === "file") return;
        await Promise.all(r.children.map(visit));
        const ls = leaves(r, isHidden);
        const hidden = allLeaves(r).every(isHidden);
        let m: Mark = { text: "", color: undefined };
        if (r.editing) m = EDITING;
        else if (ls.length && (await Promise.all(ls.map(isStaged))).every(Boolean)) m = STAGED;
        else if (ls.length && (await Promise.all(ls.map(isMerged))).every(Boolean)) m = MERGED;
        else if (ls.length) {
            // The leaf marks are in place (children first). A group folds its unstaged leaves, as its pick does; some
            // are unstaged, since not all are Staged. A clean fold that stages nothing: the indexes hold the change.
            const open = isLeaf(r) ? ls : leaves(r, taken(marks, isHidden));
            const v = await judge(ts, open, isHidden, false);
            m = v.kind === "conflicts" ? CONFLICTS : v.kind === "needs" ? NEEDS : v.plan.empty ? MERGED : CLEAN;
        }
        marks.set(r.id, hidden ? { text: [m.text, "Hidden"].filter(Boolean).join(" · "), color: m.color, hidden, struck: true } : m);
    };
    await Promise.all(roots.map(visit));
    return marks;
}
