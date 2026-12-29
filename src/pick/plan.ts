import { todo } from "../util/todo";
import type { FileChange, Row, RowId } from "../types";

/**
 * Planner: turn a row (or group) into per-file changes plus the earlier work it builds on.
 * The only per-kind code in the pick path; a new row kind gets a planner case, never its own engine.
 */
export interface PickPlan {
    changes: FileChange[];
    /** Unstaged earlier rows the change builds on (closed rows included). */
    earlier: RowId[];
    /** Rows that become Staged on success. */
    marks: RowId[];
}

export function planPick(row: Row, withEarlier: boolean): PickPlan {
    // Groups: union of children, minus gone and closed rows.
    // Worktree: commits + local changes; window's own worktree skips its commits.
    return todo("planPick");
}
