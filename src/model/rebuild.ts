import { promises as fs } from "fs";
import * as path from "path";
import { byTime, readEdits, scanTranscript, type Checkpoint, type Hunk, type RecordedEdit, type Tracked, type Transcript } from "../records/transcript";
import { backupPath, latestBackups, subagentTranscripts } from "../records/locate";

/**
 * Rebuild each prompt's file changes from checkpoints.
 * - A prompt followed by another checkpoint ends at that checkpoint: both sides are exact backup copies.
 * - The last prompt has no closing checkpoint. While the session is busy it ends at the file on disk (Current).
 *   Otherwise its recorded edits are replayed onto its checkpoint. A hunk must match exactly; on any mismatch the
 *   step ends at the disk instead and says so (convention: Never invent content).
 */

/** A side of a change: a backup file, replayed content, the working file, or absent. */
export type Side = { backup: string } | { content: string } | { disk: true } | null;

export interface StepRec {
    session: string;
    prompt: string;
    time: string;
    text: string;
    /** Absolute path → [before, after]. Only files whose sides differ (or may differ). */
    files: Map<string, [Side, Side]>;
    current: boolean;
    /** Why a side is less exact than usual; shown in the tooltip. */
    note: string | undefined;
}

/** Side of a checkpoint state (null backup: the file did not exist). */
const side = (backup: string | null): Side => (backup === null ? null : { backup });

// --- Hunk replay ---

/**
 * Apply unified-diff hunks to `text`. Every context and removed line must match exactly, else undefined.
 * Hunk lines carry no terminator, so CR line ends, "no newline at end of file" markers and empty files (whose final
 * newline after the edit is unknown) are refused.
 */
export function applyHunks(text: string, hunks: Hunk[]): string | undefined {
    if (text === "" || text.includes("\r")) return undefined;
    const ends = text.endsWith("\n");
    const lines = (ends ? text.slice(0, -1) : text).split("\n");
    const out: string[] = [];
    let i = 0;
    for (const h of hunks) {
        if (!Array.isArray(h?.lines) || typeof h.oldStart !== "number") return undefined;
        // A hunk that only inserts names the line before the insertion; one that removes names its first line.
        const start = h.lines.some(l => l[0] !== "+") ? h.oldStart - 1 : h.oldStart;
        if (start < i || start > lines.length) return undefined;
        out.push(...lines.slice(i, start));
        i = start;
        for (const l of h.lines) {
            const c = l[0], s = l.slice(1);
            if (c === "+") out.push(s);
            else if ((c === " " || c === "-") && lines[i] === s) { i++; if (c === " ") out.push(s); }
            else return undefined;
        }
    }
    out.push(...lines.slice(i));
    return out.length ? out.join("\n") + (ends ? "\n" : "") : "";
}

/** Strict UTF-8 that keeps a BOM: other encodings must fail rather than come back with replacement characters. */
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Replay `edits` (time-ordered, all for one file) onto the base side. */
async function replay(base: Side, edits: RecordedEdit[]): Promise<string | undefined> {
    let text: string | undefined;
    try {
        text = base === null ? "" : "backup" in base ? UTF8.decode(await fs.readFile(base.backup)) : undefined;
    } catch {
        return undefined; // unreadable or not UTF-8
    }
    for (const e of edits) {
        if (text === undefined) return undefined;
        text = e.content ?? applyHunks(text, e.hunks ?? []);
    }
    return text;
}

// --- Sessions ---

/** Per-session results, reused while the transcripts and the busy state are unchanged. */
const cache = new Map<string, { key: string; steps: StepRec[]; transcript: Transcript }>();

export async function rebuildSession(file: string, busy: boolean): Promise<{ steps: StepRec[]; transcript: Transcript }> {
    const t = await scanTranscript(file);
    const subs = await Promise.all((await subagentTranscripts(file)).map(scanTranscript));
    const key = [busy, t.offset, ...subs.map(s => s.offset)].join(":");
    const hit = cache.get(file);
    if (hit?.key === key) return hit;

    const cps = [...t.checkpoints].sort(byTime);
    const steps: StepRec[] = [];
    for (let k = 0; k < cps.length; k++) {
        const cp = cps[k]!, next = cps[k + 1];
        const step: StepRec = { session: t.session, prompt: cp.prompt, time: cp.time, text: t.prompts.get(cp.prompt) ?? "", files: new Map(), current: false, note: undefined };
        if (next) {
            for (const [f, s] of await withUnlisted(t, cp, next)) {
                const n = next.files.get(f);
                if (n && n.backup !== s.backup) step.files.set(f, [side(s.backup), side(n.backup)]);
            }
        } else {
            await closeLast(step, cp, busy, t, subs.filter(s => s.mtime >= Date.parse(cp.time)));
        }
        if (step.files.size) steps.push(step);
    }
    const entry = { key, steps, transcript: t };
    cache.set(file, entry);
    return entry;
}

/**
 * A checkpoint's files plus those that only the next checkpoint lists. Claude Code may never write the file list of a
 * prompt; the files it tracked then first appear in the next checkpoint, as version v. Their state at this prompt's
 * start is then:
 * - version v-1, if that backup was made during this prompt (backups are written once: their mtime is their time);
 * - absent, if v is 1 and Claude created the file in this prompt (a Write result says so).
 * Anything else stays unknown and the file is left out (its change shows under Local changes).
 */
async function withUnlisted(t: Transcript, cp: Checkpoint, next: Checkpoint): Promise<Map<string, Tracked>> {
    const files = new Map(cp.files);
    let created: Set<string> | undefined;
    for (const [f, n] of next.files) {
        const m = n.backup && !files.has(f) ? /^(.*)@v(\d+)$/.exec(n.backup) : null;
        if (!m) continue;
        const v = Number(m[2]);
        if (v > 1) {
            const prev = backupPath(t.session, path.basename(`${m[1]}@v${v - 1}`));
            const st = prev && (await fs.stat(prev).catch(() => undefined));
            if (prev && st && st.mtimeMs >= Date.parse(cp.time)) files.set(f, { backup: prev, time: cp.time });
        } else {
            // Edit results of this prompt only: the byte range between the two checkpoint lines.
            created ??= new Set((await readEdits(t.file, editsBetween(t, cp.offset, next.offset), t.cwd)).filter(e => e.created).map(e => e.file));
            if (created.has(f)) files.set(f, { backup: null, time: cp.time });
        }
    }
    return files;
}

/** Edit ranges of the main transcript between two byte offsets (ranges ascend). */
function editsBetween(t: Transcript, from: number, to: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < t.edits.length; i += 2) if (t.edits[i]! > from && t.edits[i]! < to) out.push(t.edits[i]!, t.edits[i + 1]!);
    return out;
}

/**
 * The last prompt: edits recorded after its checkpoint (main transcript by offset, subagents by time), replayed per
 * file, or the disk while busy. Only files the checkpoint tracks are taken: their backup is the exact starting state.
 */
async function closeLast(step: StepRec, cp: Checkpoint, busy: boolean, t: Transcript, subs: Transcript[]): Promise<void> {
    const own = editsBetween(t, cp.offset, Infinity);
    const all = (await Promise.all([t, ...subs].map((s, n) => readEdits(s.file, n ? s.edits : own, s.cwd ?? t.cwd))))
        .flat().filter(e => e.time >= cp.time).sort(byTime);
    // Files not listed yet: the backup made during this prompt, or none for a file Claude created.
    const tracked = new Map(cp.files);
    const unlisted = [...new Set(all.map(e => e.file).filter(f => !tracked.has(f)))];
    const found = await latestBackups(t.session, unlisted, Date.parse(cp.time));
    for (const f of unlisted) {
        const backup = found.get(f);
        if (backup || all.find(e => e.file === f)!.created) tracked.set(f, { backup: backup ?? null, time: cp.time });
    }
    const byFile = new Map<string, RecordedEdit[]>();
    for (const e of all) {
        const s = tracked.get(e.file);
        if (!s || e.time < s.time) continue;
        const list = byFile.get(e.file);
        if (list) list.push(e); else byFile.set(e.file, [e]);
    }
    step.current = busy;
    const failed: string[] = [];
    for (const [f, edits] of byFile) {
        const before = side(tracked.get(f)!.backup);
        if (busy) { step.files.set(f, [before, { disk: true }]); continue; }
        const text = await replay(before, edits);
        if (text === undefined) failed.push(f);
        step.files.set(f, [before, text === undefined ? { disk: true } : { content: text }]);
    }
    if (failed.length) step.note = `The recorded edits of ${failed.length} file(s) could not be replayed; their change ends at the file on disk.`;
}
