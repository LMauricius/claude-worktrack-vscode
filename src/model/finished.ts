import { todo } from "../util/todo";
import type { Row } from "../types";

/**
 * Decide finished / possibly merged / gone by content, never by time.
 * Finished: each file proven by (1) byte-equal commit, (2) later proven step, (3) staged-at-commit + commit holds change.
 * Possibly merged: newest commit of current or own branch holds the whole change.
 * Gone: reverse of the change found in the baseline.
 */
export async function classify(repo: string, rows: Row[], currentHead: string): Promise<void> {
    return todo("classify");
}
