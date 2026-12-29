import type * as vscode from "vscode";
import { todo } from "../util/todo";

/**
 * Watch every worktree's HEAD, index and refs, plus the working files.
 * Emits one debounced "repo changed" event; consumers recompute lazily.
 */
export function watchRepo(repo: string, onChange: () => void): vscode.Disposable {
    // FileSystemWatcher on .git/{HEAD,index,refs/**} of each worktree + workspace files; debounce ~200 ms.
    return todo("watchRepo");
}
