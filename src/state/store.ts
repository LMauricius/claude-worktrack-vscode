import type * as vscode from "vscode";
import type { RowId } from "../types";

/**
 * Persistent view state in workspace storage: closed rows, Staged marks (per worktree index) and the Show Closed switch.
 * Ids are only ever added or removed by the user's commands, never pruned (other windows may still show them).
 */
export class Store {
    private readonly closed: Set<RowId>;

    constructor(private readonly memento: vscode.Memento) {
        this.closed = new Set(memento.get<RowId[]>("closed", []));
    }

    get showClosed(): boolean { return this.memento.get("showClosed", false); }
    setShowClosed(on: boolean): Thenable<void> { return this.memento.update("showClosed", on); }

    isClosed = (id: RowId): boolean => this.closed.has(id);
    close(ids: RowId[]): Thenable<void> { ids.forEach(i => this.closed.add(i)); return this.memento.update("closed", [...this.closed]); }
    reopen(ids: RowId[]): Thenable<void> { ids.forEach(i => this.closed.delete(i)); return this.memento.update("closed", [...this.closed]); }

    /**
     * Staged marks: row id → key of the change the pick staged (engine.changeKey). A mark whose key no longer matches
     * its row is ignored. Stores of the former id list format read as empty.
     */
    staged(worktree: string): Map<RowId, string> {
        const v = this.memento.get<unknown>(`staged:${worktree}`);
        return new Map(v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v as Record<RowId, string>) : []);
    }
    markStaged(worktree: string, keys: Map<RowId, string>): Thenable<void> {
        return this.memento.update(`staged:${worktree}`, Object.fromEntries([...this.staged(worktree), ...keys]));
    }
    /** Called when the index becomes empty: every Staged mark goes at once. */
    clearStaged(worktree: string): Thenable<void> { return this.memento.update(`staged:${worktree}`, undefined); }
}
