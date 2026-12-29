import { todo } from "../util/todo";

/**
 * Find Claude Code's record directories for a repository (transcripts, checkpoints).
 * Formats are undocumented: every probe is lenient and returns nothing on doubt.
 */
export interface RecordDirs {
    transcripts: string[];
    checkpoints: string[];
}

export async function locateRecords(repo: string, worktrees: string[]): Promise<RecordDirs> {
    // Claude Code keys project dirs by a mangled cwd; one per worktree.
    return todo("locateRecords");
}
