import { todo } from "../util/todo";
import type { FileChange } from "../types";
import type { TurnRef } from "../records/transcript";
import type { Checkpoint } from "../records/checkpoint";

/**
 * Rebuild per-turn file states from checkpoints and transcript edits.
 * Hunks must match the recorded state exactly (incl. EOL / final newline); on mismatch, merge neighbouring
 * changes into one or give up. Never search for a hunk elsewhere (convention: Never invent content).
 */
export interface TurnChanges {
    turn: TurnRef;
    changes: FileChange[];
    /** Set when this turn's change could not be separated from others; the reason is shown. */
    mergedWith: TurnRef[];
}

export async function rebuild(repo: string, turns: TurnRef[], checkpoints: Checkpoint[]): Promise<TurnChanges[]> {
    return todo("rebuild");
}
