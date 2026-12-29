import { todo } from "../util/todo";
import type { Outcome } from "../types";
import type { IndexWrite } from "../git/git";
import type { PickPlan } from "./plan";

/**
 * The single pick engine: merge a plan onto the window's index entries.
 * `simulate` is what marks use; `pick` = simulate + one writeIndex. Same code, same baseline,
 * so a mark always predicts its pick (convention: Marks predict the pick).
 */
export interface Prepared {
    outcome: Outcome;
    /** Fully prepared entries; written only when the user accepts. */
    writes: IndexWrite[];
}

/** Merge every change (base = change.before, ours = index entry, theirs = change.after). Writes blobs, not the index. */
export async function simulate(worktree: string, plan: PickPlan): Promise<Prepared> {
    return todo("simulate");
}

/** Write the prepared entries in one step. Caller has already confirmed dialogs. */
export async function commit(worktree: string, prepared: Prepared): Promise<void> {
    return todo("commit");
}
