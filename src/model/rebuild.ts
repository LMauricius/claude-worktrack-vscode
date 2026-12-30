import { promises as fs } from "fs";
import * as path from "path";
import { agentDescription, backupPath, latestBackups, subagentTranscripts } from "../records/locate";
import { byTime, readEdits, readNarrations, scanTranscript, type Checkpoint, type Hunk, type RecordedEdit, type Tracked, type Transcript } from "../records/transcript";
import type { BlobId } from "../types";
import { Lru } from "../util/lru";
import type { Blobs } from "./blobs";
import { nameFor } from "./naming";

/**
 * Rebuild each prompt's work as steps (design: Prompt steps from recorded edits).
 * A prompt runs from its checkpoint to the next one. Its recorded edits are replayed per file from the checkpoint's
 * backup, and each state is hashed. A step holds the edits that follow one of Claude's texts (a narration), up to the
 * next text of the same transcript. Where the records do not allow a clean split, neighboring changes are merged into
 * one and the tooltip says so; nothing is ever guessed (convention: Never invent content).
 * - A closed prompt ends at the next checkpoint. What its edits do not explain is its Unrecorded changes step.
 * - The last prompt ends at the disk while the session is busy (its newest step is Current), else at its last edits.
 */

/** A side of a change: a stored blob, the working file, or absent. */
export type Side = { blob: BlobId } | { disk: true } | null;

export interface StepRec {
    /** Stable: the first edit's call id; the prompt's uuid for Unrecorded changes. */
    id: string;
    session: string;
    prompt: string;
    kind: "edits" | "unrecorded";
    /** First edit's time (fold order); the next checkpoint's time for Unrecorded changes. */
    time: string;
    /** Narration text, or what started the edits before the first narration (the prompt, a subagent's task). */
    text: string;
    /** Absolute path → [before, after]. At most one change per path, so that steps fold in time order. */
    files: Map<string, [Side, Side]>;
    current: boolean;
    /** Why a side is less exact than usual; shown in the tooltip. */
    note: string | undefined;
}

export interface PromptRec { session: string; prompt: string; time: string; text: string; steps: StepRec[] }

const DISK: Side = { disk: true };

// --- Utilities ---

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

/** Side of a state (null: the file is absent). */
const sideOf = (b: BlobId | null): Side => (b === null ? null : { blob: b });

const sameSide = (a: Side, b: Side): boolean =>
    a === null || b === null ? a === b : "blob" in a && "blob" in b ? a.blob === b.blob : "disk" in a && "disk" in b;

/**
 * Index of the last range in an ascending range list ([start, end, ...]) whose start lies in (lo, hi), or -1.
 * Why: finds an edit's narration by binary search, so tagging stays O(log n) per edit.
 */
function lastStart(ranges: number[], lo: number, hi: number): number {
    let a = 0, b = ranges.length / 2; // first range index whose start is >= hi
    while (a < b) { const m = (a + b) >> 1; if (ranges[2 * m]! < hi) a = m + 1; else b = m; }
    return a > 0 && ranges[2 * (a - 1)]! > lo ? a - 1 : -1;
}

/** Append to a list in a map of lists. */
function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
}

/** Edit ranges of a transcript from range index `from` on, whose start lies in (lo, hi). */
function editRanges(t: Transcript, from: number, lo: number, hi: number): number[] {
    const out: number[] = [];
    for (let i = from; i < t.edits.length; i += 2) if (t.edits[i]! > lo && t.edits[i]! < hi) out.push(t.edits[i]!, t.edits[i + 1]!);
    return out;
}

// --- Edits of a prompt ---

/**
 * A recorded edit with its step key `${transcript}\0${narration index, or -1}` and the transcript it comes from.
 * Chains keep only the metadata (payloads stripped); `offset` and `end` let a chain read the payload again.
 */
interface Tagged extends RecordedEdit { key: string; source: Transcript }

/**
 * Read edit ranges of `src` and tag each with the last narration of `src` before it. For the main transcript only
 * narrations after `floor` (the checkpoint) count: edits before the prompt's first narration form its opening step.
 */
async function tag(main: Transcript, src: Transcript, ranges: number[], floor: number): Promise<Tagged[]> {
    return (await readEdits(src.file, ranges, src.cwd ?? main.cwd))
        .map(e => ({ ...e, key: `${src.file}\0${lastStart(src.narrations, floor, e.offset)}`, source: src }));
}

/** Subagents that may have edited between `from` and `to` (ISO): written since `from`, started before `to`. */
const activeSubs = (subs: Transcript[], from: string, to: string | undefined): Transcript[] =>
    subs.filter(s => s.mtime >= Date.parse(from) && !(to && s.started && s.started >= to));

// --- Chains: per-file replay ---

/** One file's replay. Only the newest text is held; every state is kept as a blob id. */
interface Chain {
    abs: string;
    start: Tracked;
    /** s0..sk: s0 is the start, s(i+1) the state after edit i. Stops at the first edit that did not apply. */
    states: (BlobId | null)[];
    /** Every edit in time order, payloads stripped. */
    edits: Tagged[];
    /** edits[states.length - 1] did not apply (or the start is unreadable); later states are unknown. */
    broken: boolean;
    /** Text of the newest state. undefined after a break, or once dropped (an idle session). */
    text: string | undefined;
}

/** A chain at its start side. undefined when the backup cannot be hashed (vanished): the file is left out. */
async function startChain(abs: string, start: Tracked, blobs: Blobs): Promise<Chain | undefined> {
    if (start.backup === null) return { abs, start, states: [null], edits: [], broken: false, text: "" };
    const [id] = await blobs.backups(abs, [start.backup]);
    if (!id) return undefined;
    let text: string | undefined;
    try { text = UTF8.decode(await fs.readFile(start.backup)); } catch { /* unreadable or not UTF-8: no replay */ }
    return { abs, start, states: [id], edits: [], broken: text === undefined, text };
}

/** Append one edit; replay it unless the chain is broken. An edit without its payload breaks the chain. */
async function apply(chain: Chain, e: Tagged, blobs: Blobs): Promise<void> {
    const { content, hunks, created, ...meta } = e;
    chain.edits.push(meta as Tagged);
    if (chain.broken) return;
    const text = chain.text === undefined ? undefined : content ?? (hunks ? applyHunks(chain.text, hunks) : undefined);
    const id = text === undefined ? undefined : await blobs.text(chain.abs, text);
    if (id === undefined) { chain.broken = true; chain.text = undefined; return; }
    chain.text = text;
    chain.states.push(id);
}

/**
 * Replay a chain again from its start, in time order, reading its payloads once more.
 * Why: a late subagent write older than the file's newest edit, or a dropped text, leaves no state to continue from.
 */
async function resetChain(main: Transcript, chain: Chain, blobs: Blobs): Promise<void> {
    const metas = [...chain.edits].sort(byTime);
    const bySource = new Map<Transcript, Map<number, number>>(); // range start → end, per transcript
    for (const m of metas) bySource.set(m.source, (bySource.get(m.source) ?? new Map()).set(m.offset, m.end));
    const payloads = new Map<string, RecordedEdit[]>(); // `${source}\0${offset}` → edits of the chain's file
    for (const [src, ranges] of bySource) {
        const list = [...ranges].sort((a, b) => a[0] - b[0]).flat();
        for (const e of await readEdits(src.file, list, src.cwd ?? main.cwd)) if (e.file === chain.abs) push(payloads, `${src.file}\0${e.offset}`, e);
    }
    const fresh = (await startChain(chain.abs, chain.start, blobs))
        ?? { abs: chain.abs, start: chain.start, states: chain.states.slice(0, 1), edits: [], broken: true, text: undefined };
    Object.assign(chain, fresh);
    for (const m of metas) await apply(chain, { ...m, ...payloads.get(`${m.source.file}\0${m.offset}`)?.shift() }, blobs);
}

// --- Prompt replay ---

/** Replay state of one prompt. Closed prompts use it once; the last prompt keeps it and feeds it new edits. */
interface Replay {
    key: string;
    main: Transcript;
    cp: Checkpoint;
    /** Transcript file → edit range entries consumed (index into its `edits`). */
    read: Map<string, number>;
    /** Absolute path → its chain; null for a file whose start is unknown or that no worktree owns. */
    chains: Map<string, Chain | null>;
    /** Step key → its text, read once. */
    texts: Map<string, string>;
}

const newReplay = (key: string, main: Transcript, cp: Checkpoint): Replay => ({ key, main, cp, read: new Map(), chains: new Map(), texts: new Map() });

/**
 * Feed new edits (any order) into a replay. New files get their start side from `resolve` (first edit per file).
 * An edit older than its file's newest one, or one for a dropped text, makes the file replay again from the start.
 */
async function feed(r: Replay, edits: Tagged[], resolve: (first: Map<string, Tagged>) => Promise<Map<string, Tracked>>, blobs: Blobs): Promise<void> {
    edits.sort(byTime);
    // New files: resolve their start sides at once.
    const first = new Map<string, Tagged>();
    for (const e of edits) {
        if (r.chains.has(e.file) || first.has(e.file)) continue;
        if (blobs.owns(e.file)) first.set(e.file, e);
        else r.chains.set(e.file, null);
    }
    const starts = await resolve(first);
    await Promise.all([...first.keys()].map(async f => {
        const s = starts.get(f);
        r.chains.set(f, (s && (await startChain(f, s, blobs))) ?? null);
    }));
    // Per file, in time order; files replay in parallel.
    const byFile = new Map<string, Tagged[]>();
    for (const e of edits) push(byFile, e.file, e);
    await Promise.all([...byFile].map(async ([f, list]) => {
        const chain = r.chains.get(f);
        if (!chain) return;
        let reset = chain.text === undefined && !chain.broken;
        for (const e of list) {
            if (e.time < chain.start.time) continue; // made before the file's start state was recorded
            if (!reset && chain.edits.length && e.time < chain.edits[chain.edits.length - 1]!.time) reset = true;
            if (reset) { const { content, hunks, created, ...meta } = e; chain.edits.push(meta as Tagged); }
            else await apply(chain, e, blobs);
        }
        if (reset) await resetChain(r.main, chain, blobs);
    }));
}

/**
 * Texts of the steps not read yet (`firsts`: step key → its first edit). A narration that is empty or unreadable,
 * like the edits before a transcript's first narration, takes the subagent's task, else the prompt.
 */
async function readTexts(r: Replay, firsts: Map<string, Tagged>): Promise<void> {
    const todo = new Map<Transcript, { idx: number; key: string }[]>();
    for (const [key, e] of firsts) if (!r.texts.has(key)) push(todo, e.source, { idx: Number(key.split("\0")[1]), key });
    const promptText = r.main.prompts.get(r.cp.prompt) ?? "";
    await Promise.all([...todo].map(async ([src, list]) => {
        const read = list.filter(x => x.idx >= 0);
        const texts = await readNarrations(src.file, read.flatMap(x => [src.narrations[2 * x.idx]!, src.narrations[2 * x.idx + 1]!]));
        read.forEach((x, i) => texts[i] && r.texts.set(x.key, texts[i]!));
        const missing = list.filter(x => !r.texts.has(x.key));
        const task = missing.length && src !== r.main ? await agentDescription(src.file) : undefined;
        for (const x of missing) r.texts.set(x.key, task ?? promptText);
    }));
}

// --- Segments ---

interface Segmented { changes: Map<string, [Side, Side]>; notes: Map<string, string>; residue: [Side, Side] | undefined }

/**
 * Split one file's chain into per-step changes. Steps fold in `order`, so each step may own one change per file,
 * and the owners must come in fold order:
 * 1. consecutive edits of one step form a run, and each valid run gives its step the change across it;
 * 2. the first run that broke, or whose step does not come later in fold order, ends the exact part: that run (if it
 *    comes in order) or the previous valid run absorbs everything from its own start to the end, with a note;
 * 3. without such a run, a final state that differs from a recorded end side is a residue (Unrecorded changes).
 * `end`: the next checkpoint's state, the disk (busy), or undefined (idle last prompt: no residue). `current`
 * ends at the disk.
 */
function segment(chain: Chain, end: Side | undefined, order: Map<string, number>, current: string | undefined, name: (key: string) => string): Segmented {
    const s = chain.states.map(sideOf);
    const out: Segmented = { changes: new Map(), notes: new Map(), residue: undefined };
    const runs: { key: string; from: number; to: number }[] = [];
    chain.edits.forEach((e, i) => {
        const last = runs[runs.length - 1];
        if (last?.key === e.key) last.to = i + 1;
        else runs.push({ key: e.key, from: i, to: i + 1 });
    });
    const file = path.basename(chain.abs);
    let last = -1;
    for (let k = 0; k < runs.length; k++) {
        const run = runs[k]!;
        const broken = chain.broken && chain.states.length - 1 < run.to;
        const fits = order.get(run.key)! > last;
        if (!broken && fits) {
            out.changes.set(run.key, [s[run.from]!, run.key === current ? DISK : s[run.to]!]);
            last = order.get(run.key)!;
            continue;
        }
        // The exact part ends here. The first run always fits, so a previous run exists when this one does not.
        const absorber = fits ? k : k - 1;
        const owner = runs[absorber]!;
        const tail = end ?? (chain.broken ? DISK : s[s.length - 1]!);
        out.changes.set(owner.key, [s[owner.from]!, tail]);
        const others = [...new Set(runs.slice(absorber + 1).map(x => x.key))].filter(x => x !== owner.key);
        const notes = [];
        if (others.length) notes.push(`${file} also holds the edits of: ${others.map(name).join("; ")}.`);
        if (chain.broken) notes.push(`The recorded edits of ${file} could not be replayed from here on; its change ends at ${tail && "disk" in tail ? "the file on disk" : "the next recorded state"}.`);
        out.notes.set(owner.key, notes.join(" "));
        return out;
    }
    const final = s[s.length - 1]!;
    if (end !== undefined && !(end && "disk" in end) && !sameSide(final, end)) out.residue = [final, end];
    return out;
}

/** Steps of a replay, in fold order (first edit). `closing`: the next checkpoint, which adds Unrecorded changes. */
async function build(r: Replay, endOf: (abs: string) => Side | undefined, busy: boolean, closing: Checkpoint | undefined): Promise<PromptRec> {
    const chains = [...r.chains.values()].filter((c): c is Chain => !!c);
    // Fold order: steps by their first edit, ties by transcript position.
    const metas = chains.flatMap(c => c.edits).sort((a, b) => byTime(a, b) || a.offset - b.offset);
    const order = new Map<string, number>(), firsts = new Map<string, Tagged>();
    for (const m of metas) if (!order.has(m.key)) { order.set(m.key, order.size); firsts.set(m.key, m); }
    await readTexts(r, firsts);
    const current = busy ? [...order.keys()].pop() : undefined;
    const name = (key: string) => nameFor(r.texts.get(key) ?? "", undefined, []);

    const base = { session: r.main.session, prompt: r.cp.prompt, current: false, note: undefined };
    const steps = new Map<string, StepRec>(), notes = new Map<string, string[]>(), residue = new Map<string, [Side, Side]>();
    for (const chain of chains) {
        const seg = segment(chain, endOf(chain.abs), order, current, name);
        for (const [key, change] of seg.changes) {
            let step = steps.get(key);
            if (!step) steps.set(key, step = { ...base, id: firsts.get(key)!.call, kind: "edits", time: firsts.get(key)!.time, text: r.texts.get(key) ?? "", files: new Map(), current: key === current });
            step.files.set(chain.abs, change);
        }
        for (const [key, note] of seg.notes) notes.set(key, [...(notes.get(key) ?? []), note]);
        if (seg.residue) residue.set(chain.abs, seg.residue);
    }
    const list = [...steps.entries()].sort((a, b) => order.get(a[0])! - order.get(b[0])!).map(([key, step]) => {
        const n = notes.get(key);
        return n ? { ...step, note: n.join("\n") } : step;
    });
    if (closing && residue.size) list.push({ ...base, id: r.cp.prompt, kind: "unrecorded", time: closing.time, text: "", files: residue });
    return { session: r.main.session, prompt: r.cp.prompt, time: r.cp.time, text: r.main.prompts.get(r.cp.prompt) ?? "", steps: list };
}

// --- Closed prompts ---

/**
 * A checkpoint's files plus those that only the next checkpoint lists. Claude Code may never write the file list of a
 * prompt; the files it tracked then first appear in the next checkpoint, as version v. Their state at this prompt's
 * start is then:
 * - version v-1, if that backup was made during this prompt (backups are written once: their mtime is their time);
 * - absent, if v is 1 and Claude created the file in this prompt (a Write result says so).
 * Anything else stays unknown and the file is left out (its change shows under Local changes).
 */
async function withUnlisted(t: Transcript, cp: Checkpoint, next: Checkpoint, created: Set<string>): Promise<Map<string, Tracked>> {
    const files = new Map(cp.files);
    for (const [f, n] of next.files) {
        const m = n.backup && !files.has(f) ? /^(.*)@v(\d+)$/.exec(n.backup) : null;
        if (!m) continue;
        const v = Number(m[2]);
        if (v > 1) {
            const prev = backupPath(t.session, path.basename(`${m[1]}@v${v - 1}`));
            const st = prev && (await fs.stat(prev).catch(() => undefined));
            if (prev && st && st.mtimeMs >= Date.parse(cp.time)) files.set(f, { backup: prev, time: cp.time });
        } else if (created.has(f)) files.set(f, { backup: null, time: cp.time });
    }
    return files;
}

/** A prompt followed by another checkpoint: immutable, since later subagent edits belong to later prompts. */
async function closedPrompt(t: Transcript, subs: Transcript[], cp: Checkpoint, next: Checkpoint, blobs: Blobs): Promise<PromptRec> {
    const edits = [
        ...await tag(t, t, editRanges(t, 0, cp.offset, next.offset), cp.offset),
        ...(await Promise.all(activeSubs(subs, cp.time, next.time).map(s => tag(t, s, s.edits, -1))))
            .flat().filter(e => e.time >= cp.time && e.time < next.time),
    ];
    const starts = await withUnlisted(t, cp, next, new Set(edits.filter(e => e.created).map(e => e.file)));
    // Files known at both ends; hashing both backups in one call also caches the start for startChain.
    const edited = new Set(edits.map(e => e.file));
    const ends = new Map<string, Side>();
    await Promise.all([...starts].map(async ([f, s]) => {
        const n = next.files.get(f);
        if (!n || !blobs.owns(f) || (s.backup === n.backup && !edited.has(f))) return;
        const want = [s.backup, n.backup].filter((b): b is string => b !== null);
        const ids = await blobs.backups(f, want);
        if (ids.every(Boolean)) ends.set(f, n.backup === null ? null : { blob: ids[want.length - 1]! });
    }));
    const r = newReplay("", t, cp);
    const resolve = async (first: Map<string, Tagged>) => new Map([...first.keys()].filter(f => ends.has(f)).map(f => [f, starts.get(f)!]));
    await feed(r, edits.filter(e => ends.has(e.file)), resolve, blobs);
    // Files without recorded edits: their whole change is unrecorded.
    await Promise.all([...ends.keys()].filter(f => !r.chains.has(f)).map(async f => r.chains.set(f, (await startChain(f, starts.get(f)!, blobs)) ?? null)));
    return build(r, f => ends.get(f), false, next);
}

// --- The last prompt ---

/** Replay of each session's last prompt, fed incrementally. Idle ones keep blob ids only (their texts are dropped). */
const live = new Lru<string, Replay>(500);

/**
 * The last prompt: edits after its checkpoint (main transcript by offset, subagents by time). A refresh reads only
 * new edit ranges. Files the checkpoint does not list start at the backup made during this prompt, or absent for a
 * file Claude created. Busy: the newest step is Current and ends at the disk. Idle: steps end at their last edits.
 */
async function lastPrompt(t: Transcript, subs: Transcript[], cp: Checkpoint, busy: boolean, blobs: Blobs): Promise<PromptRec> {
    const key = `${cp.offset}\0${blobs.key}`;
    let r = live.get(t.file);
    if (!r || r.key !== key || (r.read.get(t.file) ?? 0) > t.edits.length) live.set(t.file, r = newReplay(key, t, cp));
    r.cp = cp; // later checkpoint lines of the same prompt add files
    const from = (s: Transcript) => r!.read.get(s.file) ?? 0;
    const edits = [
        ...await tag(t, t, editRanges(t, from(t), cp.offset, Infinity), cp.offset),
        ...(await Promise.all(activeSubs(subs, cp.time, undefined).map(s => tag(t, s, editRanges(s, from(s), -1, Infinity), -1))))
            .flat().filter(e => e.time >= cp.time),
    ];
    for (const s of [t, ...subs]) r.read.set(s.file, s.edits.length);
    const resolve = async (first: Map<string, Tagged>) => {
        const out = new Map<string, Tracked>();
        const unlisted = [...first.keys()].filter(f => { const s = cp.files.get(f); if (s) out.set(f, s); return !s; });
        const found = await latestBackups(t.session, unlisted, Date.parse(cp.time));
        for (const f of unlisted) {
            const backup = found.get(f);
            if (backup || first.get(f)!.created) out.set(f, { backup: backup ?? null, time: cp.time });
        }
        return out;
    };
    await feed(r, edits, resolve, blobs);
    const rec = await build(r, () => (busy ? DISK : undefined), busy, undefined);
    if (!busy) for (const c of r.chains.values()) if (c) c.text = undefined;
    return rec;
}

// --- Sessions ---

/** Closed prompts, keyed by their bounds; per-session results while the transcripts and the busy state are unchanged. */
const closed = new Lru<string, PromptRec>(5_000);
const sessions = new Lru<string, { key: string; prompts: PromptRec[]; transcript: Transcript }>(1_000);

export async function rebuildSession(file: string, busy: boolean, blobs: Blobs): Promise<{ prompts: PromptRec[]; transcript: Transcript }> {
    const t = await scanTranscript(file);
    const subs = await Promise.all((await subagentTranscripts(file)).map(scanTranscript));
    const key = [busy, t.offset, ...subs.map(s => s.offset), blobs.key].join(":");
    const hit = sessions.get(file);
    if (hit?.key === key) return hit;

    const cps = [...t.checkpoints].sort(byTime);
    const prompts: PromptRec[] = [];
    for (let k = 0; k < cps.length; k++) {
        const cp = cps[k]!, next = cps[k + 1];
        let rec: PromptRec;
        if (next) {
            // File counts: later checkpoint lines of a prompt add files.
            const ck = [file, cp.offset, next.offset, cp.files.size, next.files.size, blobs.key].join("\0");
            rec = closed.get(ck) ?? (await closedPrompt(t, subs, cp, next, blobs));
            closed.set(ck, rec);
        } else rec = await lastPrompt(t, subs, cp, busy, blobs);
        if (rec.steps.length) prompts.push(rec);
    }
    const entry = { key, prompts, transcript: t };
    sessions.set(file, entry);
    return entry;
}
