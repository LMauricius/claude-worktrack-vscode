import { promises as fs } from "fs";
import * as path from "path";
import { backupPath } from "./locate";
import { HOOKED } from "./snapshots";

/**
 * Transcript scanner. Read-only.
 * The scan decodes only small metadata lines (checkpoints, prompts); tool results, which are about as long as the
 * file they edited, and Claude's texts are kept as byte ranges and parsed on demand (pitfalls: do not parse payload
 * lines while scanning).
 */

// --- Utilities ---

/**
 * ISO form of a record's timestamp, or undefined when it is missing or unreadable.
 * Why: times are compared as strings (byTime) and parsed for row order and the proof bound. An empty or odd one sorts
 * wrongly and parses to NaN, so records without a readable time are left out (never guess when something happened).
 */
function isoTime(v: unknown): string | undefined {
    if (typeof v !== "string") return undefined;
    const ms = Date.parse(v);
    return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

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
    /** Byte ranges [start, end) of results whose file changes went unrecorded (unavailable diff, background Bash). */
    unknowns: number[];
    /** Byte ranges [start, end) of Claude's text lines (narrations). Each content block is written as its own line. */
    narrations: number[];
    /**
     * Calls that the snapshot hooks cover (records/snapshots HOOKED), in transcript order: the offset of the tool_use
     * line gives the call's step key, its time places a subagent's call in its prompt.
     */
    hooked: HookedCall[];
    /** Newest title set by /rename. /resume shows it before `aiTitle`. */
    customTitle: string | undefined;
    /** Newest title Claude Code generated for the session. */
    aiTitle: string | undefined;
    /** Time of the first user line: a subagent's edits cannot be older. */
    started: string | undefined;
    /** Bytes consumed; the scan resumes here. */
    offset: number;
    mtime: number;
}

/** A call that the snapshot hooks cover. */
export interface HookedCall { call: string; offset: number; time: string }

// --- Scan ---

const SNAPSHOT = Buffer.from('"type":"file-history-snapshot"');
const RESULT = Buffer.from('"toolUseResult"');
const PATCH = Buffer.from('"structuredPatch"');
const BASH_DIFF = Buffer.from('"bashEditDiff":{');
const UNAVAILABLE = Buffer.from('"unavailable":true');
// A background command changes files after its result is written: its changes are never recorded.
const BACKGROUND = Buffer.from('"backgroundTaskId":"');
const USER = Buffer.from('"type":"user"');
// Title lines start with their type; a prefix test never matches a prompt that quotes one (quotes are escaped there).
const CUSTOM_TITLE = Buffer.from('{"type":"custom-title"');
const AI_TITLE = Buffer.from('{"type":"ai-title"');
// Both must match: request blobs (`"type":"api-request-blob"`) repeat the text blocks of assistant messages.
const TEXT_BLOCK = Buffer.from('"role":"assistant","content":[{"type":"text"');
const ASSISTANT = Buffer.from('"type":"assistant","uuid"');
// A call's line. Its id and name follow at once; request blobs repeat it, so ASSISTANT must match too.
const TOOL_USE = Buffer.from('"role":"assistant","content":[{"type":"tool_use","id":"');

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
    if (!t || size < t.offset) t = { file, session, cwd: undefined, checkpoints: [], prompts: new Map(), edits: [], unknowns: [], narrations: [], hooked: [], customTitle: undefined, aiTitle: undefined, started: undefined, offset: 0, mtime: 0 };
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
        if (startsWith(line, CUSTOM_TITLE) || startsWith(line, AI_TITLE)) {
            title(t, line);
        } else if (line.includes(RESULT)) {
            const bash = line.includes(BASH_DIFF);
            if (bash || line.includes(PATCH)) t.edits.push(base + start, base + nl);
            if (line.includes(BACKGROUND) || (bash && line.includes(UNAVAILABLE))) t.unknowns.push(base + start, base + nl);
        } else if (line.includes(TEXT_BLOCK) && line.includes(ASSISTANT)) {
            t.narrations.push(base + start, base + nl);
        } else if (line.includes(TOOL_USE) && line.includes(ASSISTANT)) {
            hooked(t, line, base + start);
        } else if (line.includes(SNAPSHOT)) {
            snapshot(t, line, base + start);
        } else if (line.includes(USER)) {
            prompt(t, line);
        }
    }
    return start;
}

/** Why: `Buffer.includes` would scan the whole line, while title lines are recognized by their first bytes. */
const startsWith = (line: Buffer, prefix: Buffer): boolean => line.length >= prefix.length && line.compare(prefix, 0, prefix.length, 0, prefix.length) === 0;

/** Title line: written again on each change, so the newest one counts. Whitespace is collapsed (one-line names). */
function title(t: Transcript, line: Buffer): void {
    const d = parse(line);
    const clean = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() || undefined : undefined);
    t.customTitle = clean(d?.customTitle) ?? t.customTitle;
    t.aiTitle = clean(d?.aiTitle) ?? t.aiTitle;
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
    if (!cp) {
        const time = isoTime(s.timestamp);
        if (!time) return; // a checkpoint without a time cannot be ordered
        t.checkpoints.push(cp = { prompt: d.messageId, time, offset, files: new Map() });
    }
    for (const [key, v] of Object.entries<any>(s.trackedFileBackups)) {
        // `realParentDir` is the file's real directory; the key is relative to the session's cwd.
        const abs = typeof v?.realParentDir === "string" ? path.join(v.realParentDir, path.basename(key))
            : path.isAbsolute(key) ? key : t.cwd && path.resolve(t.cwd, key);
        if (!abs || cp.files.has(abs)) continue;
        const backup = typeof v?.backupFileName === "string" ? backupPath(t.session, v.backupFileName) : null;
        if (backup === undefined) continue; // unsafe name: drop the file rather than guess
        cp.files.set(abs, { backup, time: isoTime(v?.backupTime) ?? isoTime(s.timestamp) ?? cp.time });
    }
}

/**
 * Call line: keeps a hooked call's id, offset and time. Found by byte search, never parsed: the line also holds the
 * call's input, as long as the file a Write creates (pitfalls). The top-level time follows the message's uuid, after
 * the message; the last match is taken, since an MCP input may hold the same keys as structure.
 */
function hooked(t: Transcript, line: Buffer, offset: number): void {
    const at = line.indexOf(TOOL_USE) + TOOL_USE.length;
    const head = /^([A-Za-z0-9_-]+)","name":"([^"]+)"/.exec(line.subarray(at, at + 400).toString("latin1"));
    if (!head || !HOOKED.test(head[2]!)) return;
    const tail = line.subarray(line.lastIndexOf(ASSISTANT)).subarray(0, 200).toString("latin1");
    const time = isoTime(/^"type":"assistant","uuid":"[^"]*","timestamp":"([^"]+)"/.exec(tail)?.[1]);
    if (time) t.hooked.push({ call: head[1]!, offset, time }); // a call without a time cannot be placed in a prompt
}

/** User message line: keeps the session cwd, its first time and the prompt text by message uuid. */
function prompt(t: Transcript, line: Buffer): void {
    const d = parse(line);
    if (!d || typeof d.uuid !== "string") return;
    if (!t.cwd && typeof d.cwd === "string") t.cwd = d.cwd;
    if (!t.started) t.started = isoTime(d.timestamp);
    const c = d.message?.content;
    const text = typeof c === "string" ? c
        : Array.isArray(c) ? c.filter((x: any) => x?.type === "text").map((x: any) => String(x.text)).join("\n") : "";
    if (text) t.prompts.set(d.uuid, text.slice(0, 2000));
}

/** Comparator for records with ISO timestamps (they sort lexically). */
export const byTime = (a: { time: string }, b: { time: string }): number => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0);

// --- Edit payloads ---

export interface Hunk { oldStart: number; newStart: number; lines: string[] }

/** One recorded edit: either the full new content (Write) or hunks against the previous state. */
export interface RecordedEdit {
    file: string; // absolute
    time: string;
    content?: string;
    hunks?: Hunk[];
    /** The file did not exist before this edit (a Write that created it, or a created file of a shell command). */
    created?: boolean;
    /** The file no longer exists after this edit (a deleted file of a shell command). */
    deleted?: boolean;
    /** tool_use_id of the call. Stable, so it names step rows. */
    call: string;
    /** Byte range [offset, end) of the result line: places the edit after its narration, and lets it be read again. */
    offset: number;
    end: number;
}

/**
 * A result whose file changes went unrecorded: when it happened and where it sits.
 * Why: the single candidate rule needs the step during which the command ran, not its payload.
 */
export interface UnknownAction {
    call: string;
    time: string;
    offset: number;
    /** The command ran in the background (rather than recording no diff): a candidate in prompts covered by snapshots too. */
    background: boolean;
}

/** tool_use_id of a result line's call, or undefined. */
function callOf(d: any): string | undefined {
    const c = d?.message?.content;
    const call = Array.isArray(c) ? c.find((x: any) => typeof x?.tool_use_id === "string")?.tool_use_id : undefined;
    return typeof call === "string" ? call : undefined;
}

/**
 * Read the lines in `ranges` and hand each parsed line (undefined when unparseable) and its range to `fn`.
 * Why: readEdits and readNarrations share the open/read/parse loop; payloads are only parsed on demand (pitfalls).
 */
async function readRanges(file: string, ranges: number[], fn: (d: any, start: number, end: number) => void): Promise<void> {
    if (!ranges.length) return;
    const h = await fs.open(file, "r");
    try {
        for (let i = 0; i < ranges.length; i += 2) {
            const start = ranges[i]!, end = ranges[i + 1]!;
            const buf = Buffer.allocUnsafe(end - start);
            await h.read(buf, 0, buf.length, start);
            fn(parse(buf), start, end);
        }
    } finally {
        await h.close();
    }
}

/** Parse the edit results in the given byte ranges. Unparseable lines and failed calls yield nothing (never guess). */
export async function readEdits(file: string, ranges: number[], cwd: string | undefined): Promise<RecordedEdit[]> {
    const edits: RecordedEdit[] = [];
    const abs = (p: unknown) => typeof p !== "string" ? undefined : path.isAbsolute(p) ? p : cwd && path.resolve(cwd, p);
    await readRanges(file, ranges, (d, offset, end) => {
        const r = d?.toolUseResult;
        if (!r || typeof r !== "object") return;
        const call = callOf(d);
        const time = isoTime(d.timestamp);
        if (!call || !time) return; // a result without its call cannot name a step, one without a time cannot be placed
        const base = { time, call, offset, end };
        const f = abs(r.filePath);
        if (f && typeof r.content === "string" && (r.type === "create" || r.type === "update")) edits.push({ ...base, file: f, content: r.content, created: r.type === "create" });
        else if (f && Array.isArray(r.structuredPatch)) edits.push({ ...base, file: f, hunks: r.structuredPatch });
        const b = r.bashEditDiff;
        if (!b || typeof b !== "object") return;
        // Shell diff: files with hunks first; every other changed file yields an edit without payload, which
        // breaks its replay (its change is then merged, never guessed). A deletion needs no payload.
        const paths = (x: unknown) => (Array.isArray(x) ? x : []).map(abs).filter((p): p is string => !!p);
        const created = new Set(paths(b.createdFiles)), deleted = new Set(paths(b.deletedFiles)), seen = new Set<string>();
        const flags = (g: string) => ({ ...(created.has(g) && { created: true }), ...(deleted.has(g) && { deleted: true }) });
        for (const x of Array.isArray(b.files) ? b.files : []) {
            const g = abs(x?.filePath);
            if (!g || !Array.isArray(x.hunks) || seen.has(g)) continue;
            seen.add(g);
            edits.push({ ...base, file: g, hunks: x.hunks, ...flags(g) });
        }
        for (const g of new Set([...paths(b.changedFiles), ...created, ...deleted])) if (!seen.has(g)) edits.push({ ...base, file: g, ...flags(g) });
    });
    return edits;
}

/** Parse the candidate results in the given byte ranges. Lines without a call id yield nothing. */
export async function readUnknowns(file: string, ranges: number[]): Promise<UnknownAction[]> {
    const out: UnknownAction[] = [];
    await readRanges(file, ranges, (d, offset) => {
        const call = callOf(d), time = isoTime(d.timestamp);
        if (call && time) out.push({ call, time, offset, background: typeof d?.toolUseResult?.backgroundTaskId === "string" });
    });
    return out;
}

/** Text of narration lines (first 2000 chars each), in range order. Unparseable lines give "". */
export async function readNarrations(file: string, ranges: number[]): Promise<string[]> {
    const texts: string[] = [];
    await readRanges(file, ranges, d => {
        const c = d?.message?.content;
        texts.push(Array.isArray(c) ? c.filter((x: any) => x?.type === "text").map((x: any) => String(x.text)).join("\n").slice(0, 2000) : "");
    });
    return texts;
}
