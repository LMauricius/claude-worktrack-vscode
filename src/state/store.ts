import type * as vscode from "vscode";
import type { RowId } from "../types";

/**
 * Persistent view state in workspace storage: closed rows, Staged marks (per worktree index) and the Show Closed switch.
 * Ids are only ever added or removed by the user's commands, never pruned (other windows may still show them).
 */
export class Store {
    private readonly closed: Set<RowId>;
    /** Worktree → number of markStaged calls in this window. Lets clearStaged tell a mark made after its test. */
    private readonly marks = new Map<string, number>();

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
        this.marks.set(worktree, this.stagedVersion(worktree) + 1);
        return this.memento.update(`staged:${worktree}`, Object.fromEntries([...this.staged(worktree), ...keys]));
    }
    /** Take before testing the index; pass to clearStaged. */
    stagedVersion(worktree: string): number { return this.marks.get(worktree) ?? 0; }
    /**
     * Called when the index was found empty: every Staged mark goes at once. Skipped when a pick marked rows since
     * `version` was taken, since its index write may have come after the test. Nothing is written when nothing is stored.
     */
    clearStaged(worktree: string, version: number): Thenable<void> | undefined {
        if (version !== this.stagedVersion(worktree) || this.memento.get(`staged:${worktree}`) === undefined) return undefined;
        return this.memento.update(`staged:${worktree}`, undefined);
    }
}
