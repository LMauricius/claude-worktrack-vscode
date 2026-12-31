import * as vscode from "vscode";
import type { Entry } from "../git/git";
import { allLeaves, changeKey, holds, leaves, simulate, type Target } from "../pick/engine";
import type { FileChange, RepoPath, Row, RowId } from "../types";

/**
 * Mark = color + text (convention: Marks predict the pick). The outcome comes from the pick engine itself, against
 * the window's index. Priority: editing > staged > possibly merged > outcome; "Closed" is added to the text.
 * The color applies through a FileDecorationProvider on each row's `worktrack-row:` uri, since TreeItem has no color.
 */
export interface Mark { text: string; color: string | undefined; closed?: boolean }

const EDITING: Mark = { text: "Editing", color: "worktrack.editing" };
const STAGED: Mark = { text: "Staged", color: "worktrack.staged" };
const MERGED: Mark = { text: "Possibly merged", color: "worktrack.possiblyMerged" };
const CLEAN: Mark = { text: "Clean", color: "worktrack.clean" };
const CONFLICTS: Mark = { text: "Conflicts", color: "worktrack.conflict" };

/**
 * `trees`: HEAD tree of every worktree. A step or Local changes row is possibly merged when, for every file, the
 * window's index (HEAD plus what is staged), the window's HEAD or the row's own worktree's HEAD holds its change.
 * Commits never are by that test (spec); Current is Editing anyway. Any row whose pick would stage nothing is too.
 */
export async function computeMarks(roots: Row[], t: Target, isClosed: (id: RowId) => boolean, staged: Map<RowId, string>,
    trees: Map<string, Map<RepoPath, Entry>>): Promise<Map<RowId, Mark>> {
    const marks = new Map<RowId, Mark>();
    // A Staged mark counts only while the row still shows the change that was picked (see Store.staged).
    const keys = new Map<RowId, Promise<boolean>>();
    const isStaged = (l: Row): Promise<boolean> => {
        let k = keys.get(l.id);
        if (!k) keys.set(l.id, (k = staged.has(l.id) ? changeKey(t, l).then(key => key === staged.get(l.id)) : Promise.resolve(false)));
        return k;
    };
    const merged = new Map<RowId, Promise<boolean>>(); // per step, shared by the groups above it
    const isMerged = (l: Row): Promise<boolean> => {
        let m = merged.get(l.id);
        if (!m) {
            const heads = [t.index, trees.get(t.cwd)!, trees.get(l.worktree)!];
            const held = async (c: FileChange) => {
                for (const h of heads) if (await holds(t, h, c)) return true;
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
        const ls = leaves(r, t.cwd, isClosed);
        // A group is closed when all its rows are. Rows a pick skips (the window's own commits) are not closed.
        const closed = allLeaves(r).every(isClosed);
        let m: Mark = { text: "", color: undefined };
        if (r.editing) m = EDITING;
        else if (ls.length && (await Promise.all(ls.map(isStaged))).every(Boolean)) m = STAGED;
        else if (ls.length && (await Promise.all(ls.map(isMerged))).every(Boolean)) m = MERGED;
        else if (ls.length) {
            // A clean fold that would stage nothing: the index already holds the row's whole change.
            const p = await simulate(t, ls.flatMap(l => l.changes), false);
            m = p.outcome.kind === "conflicts" ? CONFLICTS : p.empty ? MERGED : CLEAN;
        }
        marks.set(r.id, closed ? { text: [m.text, "Closed"].filter(Boolean).join(" · "), color: m.color, closed } : m);
    };
    await Promise.all(roots.map(visit));
    return marks;
}

export const rowUri = (id: RowId): vscode.Uri => vscode.Uri.from({ scheme: "worktrack-row", path: "/" + encodeURIComponent(id) });

export class MarkDecorations implements vscode.FileDecorationProvider {
    private readonly changed = new vscode.EventEmitter<undefined>();
    readonly onDidChangeFileDecorations = this.changed.event;
    private marks = new Map<RowId, Mark>();

    set(marks: Map<RowId, Mark>): void {
        this.marks = marks;
        this.changed.fire(undefined);
    }

    provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
        if (uri.scheme !== "worktrack-row") return undefined;
        const color = this.marks.get(decodeURIComponent(uri.path.slice(1)))?.color;
        return color ? { color: new vscode.ThemeColor(color) } : undefined;
    }
}
