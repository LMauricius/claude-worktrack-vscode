import { todo } from "../util/todo";
import type { Row, Worktree } from "../types";
import type { TurnChanges } from "./rebuild";

/**
 * Build the row tree per worktree: commits, then session → prompt → unit → step, then Current and Local changes.
 * Order keys come from stable data (session's first prompt time, maker's own first edit), never from pick state.
 */
export async function buildTimeline(worktree: Worktree, turns: TurnChanges[], commits: Row[]): Promise<Row> {
    // 1. Group turns by session / prompt / unit.
    // 2. Steps = per-unit changes; Current = busy session's open step, diff ends at disk.
    // 3. Local changes = disk vs (HEAD + Claude's changes), per worktree.
    // 4. Collapse single-child groups (name moves in front), drop empty groups (Quiet view).
    return todo("buildTimeline");
}
