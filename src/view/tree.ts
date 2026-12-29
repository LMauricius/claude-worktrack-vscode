import * as vscode from "vscode";
import { todo } from "../util/todo";
import type { Row } from "../types";

/**
 * TreeDataProvider for `worktrack.work`. Rows are rebuilt off-thread of the UI; the provider only maps Row → TreeItem.
 * contextValue carries capability words (pickable, closable, closed, showable, file) used by package.json menus.
 * Clicking a row only focuses / expands; a file click previews its diff. Nothing on click writes anything.
 */
export class WorkTree implements vscode.TreeDataProvider<Row> {
    private readonly changed = new vscode.EventEmitter<Row | undefined>();
    readonly onDidChangeTreeData = this.changed.event;

    getTreeItem(row: Row): vscode.TreeItem { return todo("getTreeItem"); }
    getChildren(row?: Row): Row[] { return todo("getChildren"); }
    getParent(row: Row): Row | undefined { return todo("getParent"); }

    /** Replace the model and fire one refresh. */
    update(roots: Row[]): void { return todo("update"); }
}
