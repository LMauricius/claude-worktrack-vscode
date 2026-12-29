import { promises as fs } from "fs";
import * as path from "path";
import { backupPath } from "./locate";

/**
 * Transcript scanner. Read-only.
 * The scan decodes only small metadata lines (checkpoints, prompts); tool results, which are about as long as the
 * file they edited, are kept as byte ranges and parsed on demand (pitfalls: do not parse payload lines while scanning).
 */

/** File state at a checkpoint: the backup copy, or null when the file did not exist yet. */
export interface Tracked { backup: string | null; time: string }

/** One human prompt's checkpoint: the state of every tracked file when the prompt started. */
export interface Checkpoint {
    prompt: string; // uuid of the prompt message
    time: string; // ISO timestamp; sorts lexically
    offset: number; // byte offset of its first line: later edit results belong to this prompt or later ones
    files: Map<string, Tracked>; // absolute path → state
}

export interface Transcript {
    file: string;
    session: string;
    cwd: string | undefined;
    checkpoints: Checkpoint[];
    /** Prompt uuid → its text (first 2000 chars). */
    prompts: Map<string, string>;
    /** Byte ranges [start, end) of tool results that edited files. */
    edits: number[];
    /** Bytes consumed; the scan resumes here. */
    offset: number;
    mtime: number;
}

// --- Scan ---

const SNAPSHOT = Buffer.from('"type":"file-history-snapshot"');
const RESULT = Buffer.from('"toolUseResult"');
const PATCH = Buffer.from('"structuredPatch"');
const BASH_DIFF = Buffer.from('"bashEditDiff":{"files"');
const USER = Buffer.from('"type":"user"');

const scans = new Map<string, Transcript>();
const CHUNK = 4 << 20;

/**
 * Scan a transcript incrementally: resumes at the last complete line, so a torn last line is read next time.
 * A file that shrank was rewritten and is scanned again from the start. Reads in 4 MiB chunks, so scanning many
 * large transcripts at once stays bounded; a line longer than a chunk is carried over until its end arrives.
 */
export async function scanTranscript(file: string): Promise<Transcript> {
    const session = path.basename(file, ".jsonl");
    let t = scans.get(file);
    const { size, mtimeMs } = await fs.stat(file);
    if (!t || size < t.offset) t = { file, session, cwd: undefined, checkpoints: [], prompts: new Map(), edits: [], offset: 0, mtime: 0 };
    t.mtime = mtimeMs;
    if (size > t.offset) {
        const h = await fs.open(file, "r");
        try {
            let carry = Buffer.alloc(0);
            for (let pos = t.offset; pos < size;) {
                const buf = Buffer.allocUnsafe(Math.min(CHUNK, size - pos));
                const { bytesRead } = await h.read(buf, 0, buf.length, pos);
                if (!bytesRead) break;
                pos += bytesRead;
                const data = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
                const used = scanLines(t, data, t.offset);
                t.offset += used;
                carry = Buffer.from(data.subarray(used)); // copy: a view would pin the whole chunk
            }
        } finally {
            await h.close();
        }
    }
    scans.set(file, t);
    return t;
}

/** Process complete lines of `buf` (starting at file offset `base`); returns the bytes consumed. */
function scanLines(t: Transcript, buf: Buffer, base: number): number {
    let start = 0;
    for (let nl = buf.indexOf(10); nl >= 0; start = nl + 1, nl = buf.indexOf(10, start)) {
        const line = buf.subarray(start, nl); // a view: no copy until a line is decoded
        if (line.includes(RESULT)) {
            if (line.includes(PATCH) || line.includes(BASH_DIFF)) t.edits.push(base + start, base + nl);
        } else if (line.includes(SNAPSHOT)) {
            snapshot(t, line, base + start);
        } else if (line.includes(USER)) {
            prompt(t, line);
        }
    }
    return start;
}

function parse(line: Buffer): any {
    try { return JSON.parse(line.toString("utf8")); } catch { return undefined; }
}

/**
 * Checkpoint line. Several lines can share a prompt: later ones (updates) add files first tracked during the prompt.
 * The first state recorded for a file within a prompt is the one at its start, so it wins.
 */
function snapshot(t: Transcript, line: Buffer, offset: number): void {
    const d = parse(line);
    const s = d?.snapshot;
    if (typeof d?.messageId !== "string" || !s || typeof s.trackedFileBackups !== "object") return;
    let cp = t.checkpoints.find(c => c.prompt === d.messageId);
    if (!cp) t.checkpoints.push(cp = { prompt: d.messageId, time: String(s.timestamp ?? ""), offset, files: new Map() });
    for (const [key, v] of Object.entries<any>(s.trackedFileBackups)) {
        // `realParentDir` is the file's real directory; the key is relative to the session's cwd.
        const abs = typeof v?.realParentDir === "string" ? path.join(v.realParentDir, path.basename(key))
            : path.isAbsolute(key) ? key : t.cwd && path.resolve(t.cwd, key);
        if (!abs || cp.files.has(abs)) continue;
        const backup = typeof v?.backupFileName === "string" ? backupPath(t.session, v.backupFileName) : null;
        if (backup === undefined) continue; // unsafe name: drop the file rather than guess
        cp.files.set(abs, { backup, time: String(v.backupTime ?? s.timestamp ?? "") });
    }
}

/** User message line: keeps the session cwd and the prompt text by message uuid. */
function prompt(t: Transcript, line: Buffer): void {
    const d = parse(line);
    if (!d || typeof d.uuid !== "string") return;
    if (!t.cwd && typeof d.cwd === "string") t.cwd = d.cwd;
    const c = d.message?.content;
    const text = typeof c === "string" ? c
        : Array.isArray(c) ? c.filter((x: any) => x?.type === "text").map((x: any) => String(x.text)).join("\n") : "";
    if (text) t.prompts.set(d.uuid, text.slice(0, 2000));
}

/** Comparator for records with ISO timestamps (they sort lexically). */
export const byTime = (a: { time: string }, b: { time: string }): number => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0);

// --- Edit payloads ---

export interface Hunk { oldStart: number; lines: string[] }

/** One recorded edit: either the full new content (Write) or hunks against the previous state. */
export interface RecordedEdit {
    file: string; // absolute
    time: string;
    content?: string;
    hunks?: Hunk[];
    /** A Write that created the file: it did not exist before. */
    created?: boolean;
}

/** Parse the edit results in the given byte ranges. Unparseable lines and failed calls yield nothing (never guess). */
export async function readEdits(file: string, ranges: number[], cwd: string | undefined): Promise<RecordedEdit[]> {
    if (!ranges.length) return [];
    const edits: RecordedEdit[] = [];
    const h = await fs.open(file, "r");
    try {
        for (let i = 0; i < ranges.length; i += 2) {
            const buf = Buffer.allocUnsafe(ranges[i + 1]! - ranges[i]!);
            await h.read(buf, 0, buf.length, ranges[i]!);
            const d = parse(buf);
            const r = d?.toolUseResult;
            if (!r || typeof r !== "object") continue;
            const time = String(d.timestamp ?? "");
            const abs = (p: unknown) => typeof p !== "string" ? undefined : path.isAbsolute(p) ? p : cwd && path.resolve(cwd, p);
            const f = abs(r.filePath);
            if (f && typeof r.content === "string" && (r.type === "create" || r.type === "update")) edits.push({ file: f, time, content: r.content, created: r.type === "create" });
            else if (f && Array.isArray(r.structuredPatch)) edits.push({ file: f, time, hunks: r.structuredPatch });
            for (const b of Array.isArray(r.bashEditDiff?.files) ? r.bashEditDiff.files : []) {
                const g = abs(b?.filePath);
                if (g && Array.isArray(b.hunks)) edits.push({ file: g, time, hunks: b.hunks });
            }
        }
    } finally {
        await h.close();
    }
    return edits;
}
