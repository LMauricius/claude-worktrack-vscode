import * as path from "path";
import * as vscode from "vscode";
import type { Mark, Row, RowId } from "../types";
import { rowUri } from "./marks";

/**
 * TreeDataProvider for `worktrack.work`. It only maps prepared rows to tree items.
 * contextValue carries capability words (pickable, closable, closed, showable, file) used by package.json menus.
 * Clicking a row only expands it; a file click previews its diff. Nothing on click writes anything.
 */

/**
 * Strike a label through. VS Code's tree API has no strikethrough, so a combining long stroke (U+0336) follows every
 * code point (spread, so that surrogate pairs stay whole). Why: Staged, Possibly merged and Closed rows are struck
 * through (convention: Marks predict the pick). Type-to-find no longer matches such a label; screen readers get the
 * plain name through accessibilityInformation.
 */
const strike = (text: string): string => [...text].map(ch => ch + "\u0336").join("");

const ICONS: Record<string, string> = {
    commit: "git-commit", session: "comment-discussion", local: "person",
    prompt: "comment", slash: "symbol-keyword", shell: "terminal", claude: "hubot", hand: "person",
};

export class WorkTree implements vscode.TreeDataProvider<Row> {
    private readonly changed = new vscode.EventEmitter<undefined>();
    readonly onDidChangeTreeData = this.changed.event;
    private roots: Row[] = [];
    private marks = new Map<RowId, Mark>();

    /** Replace the model and fire one refresh. */
    update(roots: Row[], marks: Map<RowId, Mark>): void {
        this.roots = roots;
        this.marks = marks;
        this.changed.fire(undefined);
    }

    getChildren(row?: Row): Row[] {
        return row ? row.children : this.roots;
    }

    getTreeItem(row: Row): vscode.TreeItem {
        const item = new vscode.TreeItem(row.name, row.kind === "file" ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Collapsed);
        item.id = row.id;
        item.tooltip = row.tooltip;
        if (row.kind === "file") {
            const c = row.changes[0]!, abs = path.join(c.worktree, c.path);
            // Home work: the folder relative to its workspace folder, so that files of several repositories stay
            // apart. Linked work: relative to its worktree, which the row above names.
            const dir = path.dirname(row.worktree ? c.path : vscode.workspace.asRelativePath(abs));
            item.resourceUri = vscode.Uri.file(abs);
            item.description = dir === "." ? "" : dir;
            item.contextValue = "file";
            item.command = { command: "worktrack.openDiff", title: "Open Diff", arguments: [row, true] };
            return item;
        }
        const mark = this.marks.get(row.id);
        if (mark?.struck) {
            item.label = strike(row.name);
            item.accessibilityInformation = { label: row.name };
        }
        item.resourceUri = rowUri(row.id);
        // Editing rows (Current and every group above it) spin. Otherwise steps and prompt groups show their origin
        // (convention: Icons show the origin); commits and groups their kind.
        const icon = row.editing ? "loading~spin" : ICONS[row.kind === "step" || row.kind === "current" || row.kind === "prompt" ? row.origin : row.kind];
        item.iconPath = new vscode.ThemeIcon(icon ?? "circle-outline");
        item.description = [row.description, mark?.text].filter(Boolean).join(" · ");
        const words = [];
        if (mark?.closed) words.push("closed");
        else {
            words.push("pickable");
            if (!row.editing && row.kind !== "local") words.push("closable");
        }
        if (row.worktree) words.push("showable"); // linked work: Show opens its worktree
        item.contextValue = words.join(" ");
        return item;
    }
}
