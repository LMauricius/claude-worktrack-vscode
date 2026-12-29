import * as vscode from "vscode";
import type { Entry } from "../git/git";
import { holds, isLeaf, leaves, simulate, type Target } from "../pick/engine";
import type { RepoPath, Row, RowId } from "../types";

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
 * `trees`: HEAD tree of every worktree. A step is possibly merged when, for every file, the HEAD of the window's
 * worktree or of the step's own worktree holds its change. Commits, Current and Local changes never are.
 */
export async function computeMarks(roots: Row[], t: Target, isClosed: (id: RowId) => boolean, staged: Set<RowId>,
    trees: Map<string, Map<RepoPath, Entry>>): Promise<Map<RowId, Mark>> {
    const marks = new Map<RowId, Mark>();
    const merged = new Map<RowId, Promise<boolean>>(); // per step, shared by the groups above it
    const isMerged = (l: Row): Promise<boolean> => {
        let m = merged.get(l.id);
        if (!m) {
            const heads = [trees.get(t.cwd)!, trees.get(l.worktree)!];
            m = l.kind !== "step" ? Promise.resolve(false)
                : Promise.all(l.changes.map(async c => (await holds(t, heads[0]!, c)) || (await holds(t, heads[1]!, c)))).then(r => r.every(Boolean));
            merged.set(l.id, m);
        }
        return m;
    };
    const visit = async (r: Row): Promise<void> => {
        if (r.kind === "file") return;
        await Promise.all(r.children.map(visit));
        const ls = leaves(r, t.cwd, isClosed);
        const closed = isLeaf(r) ? isClosed(r.id) : !ls.length; // a group is closed when all its rows are
        let m: Mark = { text: "", color: undefined };
        if (r.editing) m = EDITING;
        else if (ls.length && ls.every(l => staged.has(l.id))) m = STAGED;
        else if (ls.length && (await Promise.all(ls.map(isMerged))).every(Boolean)) m = MERGED;
        else if (ls.length) m = (await simulate(t, ls.flatMap(l => l.changes), false)).outcome.kind === "clean" ? CLEAN : CONFLICTS;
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
