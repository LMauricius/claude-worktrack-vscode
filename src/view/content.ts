import * as vscode from "vscode";
import { todo } from "../util/todo";

/**
 * Virtual documents for diff sides: `worktrack-blob:/<repo-hash>/<blob-id>/<path>`.
 * Keyed by immutable blob ids so VS Code's URI cache never shows stale content.
 */
export class BlobContent implements vscode.TextDocumentContentProvider {
    provideTextDocumentContent(uri: vscode.Uri): Promise<string> { return todo("provideTextDocumentContent"); }
}
