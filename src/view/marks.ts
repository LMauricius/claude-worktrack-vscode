import * as vscode from "vscode";
import type { Mark, RowId } from "../types";

/**
 * Colors of marks (see pick/marks.ts). They apply through a FileDecorationProvider on each row's `worktrack-row:` uri,
 * since TreeItem has no color.
 */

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
