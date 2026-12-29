import { todo } from "../util/todo";

/**
 * Transcript scanner. Read-only.
 * Scan pass keeps byte ranges only; payloads (often as large as the edited file) are parsed on demand
 * (pitfalls: do not parse payload lines while scanning).
 */

export interface TurnRef {
    session: string;
    promptIndex: number;
    origin: "prompt" | "slash" | "shell" | "claude";
    /** Subagent / task / self-started job id; undefined = rest of the prompt. */
    unit: string | undefined;
    time: number;
    /** Byte range in the transcript file of each tool result that edited a file. */
    edits: { file: string; start: number; end: number; ok: boolean }[];
    /** Plan title / single tracked task / first prompt sentence (naming sources 1, 2, 4). */
    nameHints: string[];
    busy: boolean;
}

/** Incremental scan: resumes from the last byte offset per file; tolerates a torn last line. */
export async function scanTranscript(file: string, fromOffset: number): Promise<{ turns: TurnRef[]; offset: number }> {
    return todo("scanTranscript");
}

/** Parse one edit payload. Returns undefined for failed calls and unparseable lines (never guess). */
export async function readEdit(file: string, range: { start: number; end: number }): Promise<RecordedEdit | undefined> {
    return todo("readEdit");
}

export interface RecordedEdit {
    /** Absolute path; older transcripts are cwd-relative and are resolved here. */
    path: string;
    original: Buffer | undefined;
    hunks: { oldStart: number; oldLines: string[]; newLines: string[] }[];
}
