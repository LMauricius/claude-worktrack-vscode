import * as vscode from "vscode";
import { todo } from "../util/todo";
import type { Outcome, WorkState } from "../types";

/**
 * Mark = color + description text. Color applies via FileDecorationProvider on each row's resourceUri
 * (scheme `worktrack-row`), since TreeItem has no color of its own.
 * Priority: editing > staged > possibly merged > outcome. Gone fades, closed strikes through.
 */
export function markText(outcome: Outcome | undefined, state: WorkState): string {
    return todo("markText");
}

export class MarkDecorations implements vscode.FileDecorationProvider {
    private readonly changed = new vscode.EventEmitter<vscode.Uri[]>();
    readonly onDidChangeFileDecorations = this.changed.event;

    provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined { return todo("provideFileDecoration"); }
}
