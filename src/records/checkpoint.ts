import { todo } from "../util/todo";

/**
 * Checkpoint reader. Read-only. Only human prompts create checkpoints; shell edits leave none.
 */
export interface Checkpoint {
    session: string;
    promptIndex: number;
    /** Absolute path → backup file (inside the checkpoint dir, confined). */
    backups: Map<string, string>;
}

export async function listCheckpoints(dir: string): Promise<Checkpoint[]> {
    return todo("listCheckpoints");
}
