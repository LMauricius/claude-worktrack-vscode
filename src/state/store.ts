import type * as vscode from "vscode";
import { todo } from "../util/todo";
import type { RowId } from "../types";

/**
 * Persistent view state: closed rows (shared by all windows of the repo) and Staged marks (per worktree index).
 * Lives in workspace storage, shared across windows: never prune what another window may still show.
 */
export class Store {
    constructor(private readonly memento: vscode.Memento) {}

    isClosed(id: RowId): boolean { return todo("isClosed"); }
    close(ids: RowId[]): Thenable<void> { return todo("close"); }
    reopen(ids: RowId[]): Thenable<void> { return todo("reopen"); }

    isStaged(worktree: string, id: RowId): boolean { return todo("isStaged"); }
    markStaged(worktree: string, ids: RowId[]): Thenable<void> { return todo("markStaged"); }
    /** Called when the index becomes empty. */
    clearStaged(worktree: string): Thenable<void> { return todo("clearStaged"); }
}
