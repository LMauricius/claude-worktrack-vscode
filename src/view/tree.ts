import * as path from "path";
import * as vscode from "vscode";
import type { Row, RowId } from "../types";
import { rowUri, type Mark } from "./marks";

/**
 * TreeDataProvider for `worktrack.work`. It only maps prepared rows to tree items.
 * contextValue carries capability words (pickable, closable, closed, showable, file) used by package.json menus.
 * Clicking a row only expands it; a file click previews its diff. Nothing on click writes anything.
 */

const ICONS: Record<string, string> = {
    worktree: "repo", commit: "git-commit", session: "comment-discussion", current: "loading~spin", local: "person",
    prompt: "comment", slash: "symbol-keyword", shell: "terminal", claude: "hubot", hand: "person",
};

export class WorkTree implements vscode.TreeDataProvider<Row> {
    private readonly changed = new vscode.EventEmitter<undefined>();
    readonly onDidChangeTreeData = this.changed.event;
    private roots: Row[] = [];
    private marks = new Map<RowId, Mark>();
    private window = "";

    /** Replace the model and fire one refresh. */
    update(roots: Row[], marks: Map<RowId, Mark>, window: string): void {
        this.roots = roots;
        this.marks = marks;
        this.window = window;
        this.changed.fire(undefined);
    }

    getChildren(row?: Row): Row[] {
        return row ? row.children : this.roots;
    }

    getTreeItem(row: Row): vscode.TreeItem {
        const item = new vscode.TreeItem(row.name, row.kind === "file" ? vscode.TreeItemCollapsibleState.None
            : row.kind === "worktree" ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
        item.id = row.id;
        item.tooltip = row.tooltip;
        if (row.kind === "file") {
            const dir = path.posix.dirname(row.changes[0]!.path);
            item.resourceUri = vscode.Uri.file(path.join(row.worktree, row.changes[0]!.path));
            item.description = dir === "." ? "" : dir;
            item.contextValue = "file";
            item.command = { command: "worktrack.openDiff", title: "Open Diff", arguments: [row, true] };
            return item;
        }
        const mark = this.marks.get(row.id);
        item.resourceUri = rowUri(row.id);
        // Steps and prompt groups show their origin (convention: Icons show the origin); commits and groups their kind.
        item.iconPath = new vscode.ThemeIcon(ICONS[row.kind === "step" || row.kind === "prompt" ? row.origin : row.kind] ?? "circle-outline");
        item.description = [row.description, mark?.text].filter(Boolean).join(" · ");
        const words = [];
        if (mark?.closed) words.push("closed");
        else {
            words.push("pickable");
            if (!row.editing && row.kind !== "local" && row.kind !== "worktree") words.push("closable");
        }
        if (row.kind === "worktree" && row.worktree !== this.window) words.push("showable");
        item.contextValue = words.join(" ");
        return item;
    }
}
