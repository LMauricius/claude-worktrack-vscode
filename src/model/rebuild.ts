import { promises as fs } from "fs";
import * as path from "path";
import { agentDescription, backupPath, latestBackups, subagentTranscripts } from "../records/locate";
import { readSnapshots, type Snapshot } from "../records/snapshots";
import { byTime, readEdits, readNarrations, readUnknowns, scanTranscript, type Checkpoint, type HookedCall, type Hunk, type RecordedEdit, type Tracked, type Transcript } from "../records/transcript";
import type { BlobId } from "../types";
import { Lru } from "../util/lru";
import type { Blobs } from "./blobs";
import { nameFor } from "./naming";
import { promptSpan, readLog, type Log, type PromptSpan } from "./snapshots";

/**
 * Rebuild each prompt's work as steps (design: Prompt steps from recorded edits).
 * A prompt runs from its checkpoint to the next one. Its recorded edits are replayed per file from the checkpoint's
 * backup, and each state is hashed. A step holds the edits that follow one of Claude's texts (a narration), up to the
 * next text of the same transcript. Where the records do not allow a clean split, neighboring changes are merged into
 * one and the tooltip says so; nothing is ever guessed (convention: Never invent content).
 * - A closed prompt ends at the next checkpoint. What its edits do not explain is its Unrecorded changes step.
 * - The last prompt ends at the disk while the session is busy (its newest step is Current), else at its last edits.
 * - A file without a recorded start (most files that only shell commands touch) gets one by undoing its edits from its
 *   anchor: its state at the next prompt's start, or the disk (design: Shell edits in steps). Sessions are therefore
 *   rebuilt newest prompt first. A backup made during the prompt is an anchor for the edits made before it.
 * - What no step records (edits that cannot be undone, or shell edits without a diff that an undone start holds) is
 *   a gap: it opens the prompt as Unrecorded changes, from whatever the timeline lists before it, so every file's
 *   rows stay one unbroken chain. A working file modified after the prompt ended gives no gap: it may hold later work.
 */

/**
 * A side of a change: a stored blob, the working file, or absent. `gap` is only a before side: the state the timeline
 * lists before it (the newest earlier listed state, else HEAD), since this prompt's start is unknown.
 */
export type Side = { blob: BlobId } | { disk: true } | { gap: true } | null;

export interface StepRec {
    /** Stable: the first edit's call id; the prompt's uuid for Unrecorded changes. */
    id: string;
    session: string;
    prompt: string;
    kind: "edits" | "unrecorded";
    /** First edit's time (fold order); the next checkpoint's time for Unrecorded changes, the prompt's for a gap. */
    time: string;
    /**
     * Commits older than this cannot hold the step's after sides: its first edit, or for Unrecorded changes the
     * prompt's last edit, since an unrecorded change may have happened at any moment after it.
     */
    since: string;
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
const GAP: Side = { gap: true };

/**
 * A file's state at a prompt boundary. null: the file is absent. `stale`: read from a working file that changed after
 * the prompt ended (or is absent), or undone from such a state. It may hold later work (another session, edits by
 * hand), so nothing undone from it becomes a gap, which would claim that work.
 * `head`: only on a stale working file, HEAD's version of it (stale too: it may hold later commits), which derive
 * tries first. Why: states undone from the disk hold the edits by hand, so no commit holds them byte for byte and
 * committed work comes back as Possibly merged. The disk stays the fallback, for Claude's work that HEAD lacks.
 * Never copied into a derived start: only the working file itself is read at two states.
 */
interface Anchor { blob: BlobId | null; text: string | null; stale?: true; head?: Anchor }

/** What a prompt knows of a file at its start, for the prompt before it. undefined: unknown (no derivation). */
type Boundary = Tracked | Anchor | undefined;

/** A chain's start: a recorded backup, or a state derived by undoing edits from an anchor. */
type Start = Tracked | { derived: true; time: string };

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

/**
 * Undo hunks: "+" and "-" swapped, placed at `newStart`. Strict, like applyHunks.
 * Why: the start of a file without a backup is only known from a later state.
 */
export function revertHunks(text: string, hunks: Hunk[]): string | undefined {
    const swap = (l: string) => (l[0] === "+" ? "-" : l[0] === "-" ? "+" : l[0]) + l.slice(1);
    if (!hunks.every(h => Array.isArray(h?.lines) && h.lines.every(l => typeof l === "string"))) return undefined;
    return applyHunks(text, hunks.map(h => ({ oldStart: h.newStart, newStart: h.oldStart, lines: h.lines.map(swap) })));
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

/** Ranges of a range list from range index `from` on, whose start lies in (lo, hi). */
function rangesIn(list: number[], from: number, lo: number, hi: number): number[] {
    const out: number[] = [];
    for (let i = from; i < list.length; i += 2) if (list[i]! > lo && list[i]! < hi) out.push(list[i]!, list[i + 1]!);
    return out;
}

/**
 * A file's text as an anchor, from `file` (the working file `abs`, or a backup of it): absent when the working file
 * does not exist, undefined when unreadable, not UTF-8 or not owned. `end` (ms): when the prompt ended; a working
 * file modified later is stale. Its mtime is read after its content, so a write in between counts as later. A stale
 * one carries HEAD's version as `head`, unless HEAD equals it.
 */
async function readAnchor(abs: string, file: string, blobs: Blobs, end: number): Promise<Anchor | undefined> {
    const disk = await readFileAnchor(abs, file, blobs, end);
    if (!disk?.stale) return disk; // only a working file is ever stale
    const head = await blobs.head(abs);
    return head && head.blob !== disk.blob ? { ...disk, head: { ...head, stale: true } } : disk;
}

/** readAnchor without the HEAD alternative. */
async function readFileAnchor(abs: string, file: string, blobs: Blobs, end: number): Promise<Anchor | undefined> {
    let buf: Buffer;
    try { buf = await fs.readFile(file); } catch (e: any) { return e?.code === "ENOENT" && file === abs ? { blob: null, text: null, stale: true } : undefined; }
    const mtime = file !== abs ? -Infinity : (await fs.stat(file).catch(() => undefined))?.mtimeMs ?? Infinity;
    const stale = mtime > end ? { stale: true as const } : {};
    let text: string;
    try { text = UTF8.decode(buf); } catch { return undefined; }
    const blob = await blobs.text(abs, text);
    return blob === undefined ? undefined : { blob, text, ...stale };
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

/** Candidate results of `src` (changes not recorded), tagged with their step keys like edits. They carry no file. */
async function tagUnknowns(src: Transcript, ranges: number[], floor: number): Promise<(Tagged & { background: boolean })[]> {
    return (await readUnknowns(src.file, ranges))
        .map(u => ({ ...u, file: "", end: u.offset, key: `${src.file}\0${lastStart(src.narrations, floor, u.offset)}`, source: src }));
}

/** Subagents that may have edited between `from` and `to` (ISO): written since `from`, started before `to`. */
const activeSubs = (subs: Transcript[], from: string, to: string | undefined): Transcript[] =>
    subs.filter(s => s.mtime >= Date.parse(from) && !(to && s.started && s.started >= to));

// --- Chains: per-file replay ---

/** One file's replay. Only the newest text is held; every state is kept as a blob id. */
interface Chain {
    abs: string;
    start: Start;
    /** s0..sk: s0 is the start, s(i+1) the state after edit i. Stops at the first edit that did not apply. */
    states: (BlobId | null)[];
    /** Every edit in time order, payloads stripped. */
    edits: Tagged[];
    /** edits[states.length - 1] did not apply (or the start is unreadable); later states are unknown. */
    broken: boolean;
    /** Text of the newest state. undefined after a break, or once dropped (an idle session). */
    text: string | undefined;
    /** How many leading edits were made before the start backup and undone from it (their states lead `states`). */
    undone: number;
    /** Edits made before the start backup that could not be undone from it (stripped): the chain starts at the backup. */
    early: Tagged[];
    /**
     * The prompt opens with a gap up to the start: the start was undone from a later state that is not stale, or it
     * is a backup with `early` edits. Changes without a record (shell edits without a diff) then sit in the start.
     */
    opens: boolean;
}

/**
 * A chain from a recorded start, with `edits` (one file, payloads, time order) replayed. A backup is made at a file's
 * first tool edit, so it already holds the edits made before its time (shell edits, usually): those are undone from
 * it, their states lead the chain, and `anchor` is the start they give. Edits that cannot be undone stay `early`.
 * undefined when the backup cannot be hashed (vanished): the file is left out.
 */
async function startChain(abs: string, start: Tracked, edits: Tagged[], blobs: Blobs): Promise<{ chain: Chain; anchor: Anchor | undefined } | undefined> {
    const pre = edits.filter(e => e.time < start.time);
    let chain: Chain, anchor: Anchor | undefined;
    if (start.backup === null) chain = { abs, start, states: [null], edits: [], broken: false, text: "", undone: 0, early: pre.map(strip), opens: pre.length > 0 };
    else {
        const [id] = await blobs.backups(abs, [start.backup]);
        if (!id) return undefined;
        let text: string | undefined;
        try { text = UTF8.decode(await fs.readFile(start.backup)); } catch { /* unreadable or not UTF-8: no replay */ }
        const d = pre.length && text !== undefined ? await derive(abs, pre, { blob: id, text }, start.time, blobs) : undefined;
        chain = d ? { ...d.chain, start, undone: pre.length }
            : { abs, start, states: [id], edits: [], broken: text === undefined, text, undone: 0, early: pre.map(strip), opens: pre.length > 0 };
        anchor = d?.start;
    }
    for (const e of edits) if (e.time >= start.time) await apply(chain, e, blobs);
    return { chain, anchor };
}

/** An edit without its payload: what chains keep. */
function strip(e: Tagged): Tagged {
    const { content, hunks, created, deleted, ...meta } = e;
    return meta as Tagged;
}

/**
 * Append one edit; replay it unless the chain is broken. An edit without its payload breaks the chain.
 * A deletion makes the file absent; its text becomes "", as at an absent start.
 */
async function apply(chain: Chain, e: Tagged, blobs: Blobs): Promise<void> {
    chain.edits.push(strip(e));
    if (chain.broken) return;
    if (e.deleted && chain.text !== undefined) { chain.text = ""; chain.states.push(null); return; }
    const { content, hunks } = e;
    const text = chain.text === undefined ? undefined : content ?? (hunks ? applyHunks(chain.text, hunks) : undefined);
    const id = text === undefined ? undefined : await blobs.text(chain.abs, text);
    if (id === undefined) { chain.broken = true; chain.text = undefined; return; }
    chain.text = text;
    chain.states.push(id);
}

/** Edits of one file with their payloads read again, in time order. Why: chains keep only stripped metadata. */
async function withPayloads(main: Transcript, abs: string, edits: Tagged[]): Promise<Tagged[]> {
    const metas = [...edits].sort(byTime);
    const bySource = new Map<Transcript, Map<number, number>>(); // range start → end, per transcript
    for (const m of metas) bySource.set(m.source, (bySource.get(m.source) ?? new Map()).set(m.offset, m.end));
    const payloads = new Map<string, RecordedEdit[]>(); // `${source}\0${offset}` → edits of the file
    for (const [src, ranges] of bySource) {
        const list = [...ranges].sort((a, b) => a[0] - b[0]).flat();
        for (const e of await readEdits(src.file, list, src.cwd ?? main.cwd)) if (e.file === abs) push(payloads, `${src.file}\0${e.offset}`, e);
    }
    return metas.map(m => ({ ...m, ...payloads.get(`${m.source.file}\0${m.offset}`)?.shift() }));
}

/**
 * The state before one undoable edit, given the state after it. undefined: the edit cannot be undone, namely a
 * deletion (the final newline of the removed text is unknown), a Write that did not create the file, an edit
 * without payload, or a hunk that does not undo. A creation must undo to nothing.
 */
function undo(e: Tagged, after: string | null): string | null | undefined {
    if (after === null || e.deleted) return undefined;
    const before = e.content !== undefined ? (e.created && e.content === after ? "" : undefined)
        : e.hunks ? (after === "" ? undefined : revertHunks(after, e.hunks)) : undefined;
    if (before === undefined) return undefined;
    return e.created ? (before === "" ? null : undefined) : before;
}

/**
 * The chain of a file without a recorded start: its edits (one file, with payloads) undone from `anchor`, newest
 * first, from `anchor.head` when its edits undo from it. Only one text is held at a time, besides the anchor's own
 * (two with `head`). Returns the chain and its start, which is the anchor of the prompt before.
 */
async function derive(abs: string, edits: Tagged[], anchor: Anchor, time: string, blobs: Blobs): Promise<{ chain: Chain; start: Anchor } | undefined> {
    if (anchor.head) {
        const d = await derive(abs, edits, anchor.head, time, blobs);
        if (d) return d;
    }
    const list = [...edits].sort(byTime);
    const states: (BlobId | null)[] = [anchor.blob];
    let text = anchor.text;
    for (let i = list.length - 1; i >= 0; i--) {
        const before = undo(list[i]!, text);
        if (before === undefined) return undefined;
        const id = before === null ? null : await blobs.text(abs, before);
        if (id === undefined) return undefined;
        states.push(id);
        text = before;
    }
    states.reverse();
    const chain: Chain = { abs, start: { derived: true, time }, states, edits: list.map(strip), broken: false, text: anchor.text ?? "", undone: 0, early: [], opens: !anchor.stale };
    return { chain, start: { blob: states[0]!, text, ...(anchor.stale && { stale: true as const }) } };
}

/**
 * Replay a chain again from its start, in time order, reading its payloads once more. A derived chain is derived
 * again from the disk (only the live prompt resets chains). Returns the new undone start, if any.
 * Why: a late subagent write older than the file's newest edit, or a dropped text, leaves no state to continue from.
 */
async function resetChain(main: Transcript, chain: Chain, blobs: Blobs): Promise<Anchor | undefined> {
    const edits = await withPayloads(main, chain.abs, [...chain.early, ...chain.edits]);
    const broken = { states: chain.states.slice(0, 1), edits: edits.map(strip), broken: true, text: undefined, undone: 0, early: [], opens: false };
    if ("derived" in chain.start) {
        const anchor = await readAnchor(chain.abs, chain.abs, blobs, main.mtime);
        const d = anchor && (await derive(chain.abs, edits, anchor, chain.start.time, blobs));
        Object.assign(chain, d ? d.chain : broken);
        return d?.start;
    }
    const made = await startChain(chain.abs, chain.start, edits, blobs);
    Object.assign(chain, made?.chain ?? broken);
    return made?.anchor;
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
    /** Start undone from an anchor (derived chains, and chains with `undone`); undefined once its text is dropped. */
    derived: Map<string, Anchor | undefined>;
    /** Files left out because their edits do not undo from their anchor: the end side of their gap. */
    gaps: Map<string, Side>;
}

const newReplay = (key: string, main: Transcript, cp: Checkpoint): Replay =>
    ({ key, main, cp, read: new Map(), chains: new Map(), texts: new Map(), derived: new Map(), gaps: new Map() });

/**
 * Feed new edits (any order) into a replay. New files get their start side from `resolve` (first edit per file) and
 * replay their edits from it. In a known file, an edit older than its newest one or than its start, or one for a
 * dropped text, makes the file replay again from the start. Owned new files that `resolve` gives no start go to
 * `orphans` with their edits, for the caller to derive.
 */
async function feed(r: Replay, edits: Tagged[], resolve: (first: Map<string, Tagged>) => Promise<Map<string, Tracked>>, blobs: Blobs, orphans: Map<string, Tagged[]>): Promise<void> {
    edits.sort(byTime);
    const byFile = new Map<string, Tagged[]>();
    for (const e of edits) push(byFile, e.file, e);
    // New files: resolve their start sides at once.
    const first = new Map<string, Tagged>();
    for (const [f, list] of byFile) {
        if (r.chains.has(f)) continue;
        if (blobs.owns(f)) first.set(f, list[0]!);
        else r.chains.set(f, null);
    }
    const starts = await resolve(first);
    // Per file, in time order; files replay in parallel.
    await Promise.all([...byFile].map(async ([f, list]) => {
        if (first.has(f)) {
            const s = starts.get(f);
            if (!s) { orphans.set(f, list); return; }
            const made = await startChain(f, s, list, blobs);
            r.chains.set(f, made?.chain ?? null);
            r.derived.set(f, made?.anchor);
            return;
        }
        const chain = r.chains.get(f);
        if (!chain) return;
        let reset = chain.text === undefined && !chain.broken;
        for (const e of list) {
            const newest = chain.edits[chain.edits.length - 1];
            if (!reset && (e.time < chain.start.time || (newest && e.time < newest.time))) reset = true;
            if (reset) chain.edits.push(strip(e));
            else await apply(chain, e, blobs);
        }
        if (reset) r.derived.set(f, await resetChain(r.main, chain, blobs));
    }));
}

/**
 * Derive the chains of orphans (see feed) from their anchors. A file that cannot be derived is left out, and its
 * change becomes a gap up to its anchor. A stale anchor gives no gap (the change shows under Local changes while no
 * later step claims it). An unknown anchor means a later prompt left the file out too, and its gap already holds
 * this change.
 */
async function deriveOrphans(r: Replay, orphans: Map<string, Tagged[]>, anchorOf: (abs: string) => Promise<Anchor | undefined>, blobs: Blobs): Promise<void> {
    await Promise.all([...orphans].map(async ([f, list]) => {
        const anchor = await anchorOf(f);
        const d = anchor && (await derive(f, list, anchor, r.cp.time, blobs));
        r.chains.set(f, d ? d.chain : null);
        r.derived.set(f, d?.start);
        if (anchor && !anchor.stale && !d) r.gaps.set(f, sideOf(anchor.blob));
    }));
}

/**
 * What a prompt knows of each file at its start: `base` (the start sides it resolved), overridden by its chains.
 * Why: these are the anchors of the prompt before it. A file left out or with a gap is unknown, so no earlier prompt
 * derives it (the gap already holds their change).
 */
function boundary(r: Replay, base: Map<string, Tracked>): Map<string, Boundary> {
    const out = new Map<string, Boundary>(base);
    for (const [f, c] of r.chains) out.set(f, !c || c.early.length ? undefined : "derived" in c.start || c.undone ? r.derived.get(f) : c.start);
    return out;
}

/**
 * Texts of the steps not read yet (`firsts`: step key → its first edit). A narration that is empty or unreadable,
 * like the edits before a transcript's first narration, takes the subagent's task, else the prompt.
 */
async function readTexts(r: Replay, firsts: Map<string, { source: Transcript }>): Promise<void> {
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
            // Only the file's last run may end at the disk: a snapshot row can follow the current step.
            out.changes.set(run.key, [s[run.from]!, run.key === current && k === runs.length - 1 ? DISK : s[run.to]!]);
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

/** Note of a step that took the changes of the only command whose changes went unrecorded. */
const CANDIDATE = "Holds changes that no record explains; this step ran the only command whose changes were not recorded.";

/**
 * Steps of a replay, in fold order (first edit). `closing`: the next checkpoint, which adds Unrecorded changes.
 * `unknowns`: the prompt's results whose changes went unrecorded. When they all ran during one step (the single
 * candidate), that step takes the Unrecorded changes of each file that no later step owns, with a note.
 * Gaps (see deriveOrphans, Chain.early) open the prompt as a second Unrecorded changes step.
 * `snap`: chains from snapshots (see snapChains), whose row keys become Unrecorded changes rows among the steps.
 */
async function build(r: Replay, endOf: (abs: string) => Side | undefined, busy: boolean, closing: Checkpoint | undefined, unknowns: Tagged[] = [], snap?: SnapParts): Promise<PromptRec> {
    const chains = [...[...r.chains.values()].filter((c): c is Chain => !!c), ...(snap?.chains ?? [])];
    const rows = snap?.rows ?? new Map<string, SnapRow>();
    const candidate = closing && new Set(unknowns.map(u => u.key)).size === 1 ? [...unknowns].sort(byTime)[0] : undefined;
    // Fold order: steps by their first edit (or the candidate's first action), ties by transcript position.
    const metas = [...chains.flatMap(c => c.edits), ...(candidate ? [candidate] : [])].sort((a, b) => byTime(a, b) || a.offset - b.offset);
    const order = new Map<string, number>(), firsts = new Map<string, Tagged>();
    for (const m of metas) if (!order.has(m.key)) { order.set(m.key, order.size); firsts.set(m.key, m); }
    // Texts of the steps, and of the steps that a shared row names.
    const named = new Map<string, { source: Transcript }>([...firsts].filter(([k]) => !rows.has(k)));
    for (const row of rows.values()) for (const c of row.steps) if (!named.has(c.key)) named.set(c.key, c);
    await readTexts(r, named);
    const current = busy ? [...order.keys()].filter(k => !rows.has(k)).pop() : undefined;
    const name = (key: string) => (rows.has(key) ? "Unrecorded changes" : nameFor(r.texts.get(key) ?? "", undefined, []));

    const base = { session: r.main.session, prompt: r.cp.prompt, current: false, note: undefined };
    const steps = new Map<string, StepRec>(), notes = new Map<string, string[]>(), residue = new Map<string, [Side, Side]>();
    const stepOf = (key: string): StepRec => {
        let step = steps.get(key);
        const { call, time } = firsts.get(key)!;
        const row = rows.has(key);
        if (!step) steps.set(key, step = { ...base, id: call, kind: row ? "unrecorded" : "edits", time, since: time, text: row ? "" : r.texts.get(key) ?? "", files: new Map(), current: key === current });
        return step;
    };
    const lastOwner = new Map<string, number>(); // file → fold position of its last owning step
    for (const chain of chains) {
        const seg = segment(chain, endOf(chain.abs), order, current, name);
        for (const [key, change] of seg.changes) {
            stepOf(key).files.set(chain.abs, change);
            lastOwner.set(chain.abs, Math.max(lastOwner.get(chain.abs) ?? -1, order.get(key)!));
        }
        for (const [key, note] of seg.notes) notes.set(key, [...(notes.get(key) ?? []), note]);
        if (seg.residue) residue.set(chain.abs, seg.residue);
    }
    for (const [key, row] of rows) if (steps.has(key)) push(notes, key, row.steps.length ? `${row.note} ${row.steps.map(c => name(c.key)).join("; ")}.` : row.note);
    for (const [key, note] of snap?.notes ?? []) push(notes, key, note);
    // Single candidate: its step takes the residue of each file that no later step owns. Its own change of such a
    // file (it is then the last owner) is extended to the end; otherwise it gains the residue itself.
    if (candidate && residue.size) {
        const at = order.get(candidate.key)!;
        let moved = false;
        for (const [f, [final, end]] of residue) {
            if ((lastOwner.get(f) ?? -1) > at) continue;
            const step = stepOf(candidate.key), own = step.files.get(f);
            step.files.set(f, [own ? own[0] : final, end]);
            residue.delete(f);
            moved = true;
        }
        if (moved && !notes.get(candidate.key)?.includes(CANDIDATE)) push(notes, candidate.key, CANDIDATE);
    }
    const list = [...steps.entries()].sort((a, b) => order.get(a[0])! - order.get(b[0])!).map(([key, step]) => {
        const n = notes.get(key);
        return n ? { ...step, note: n.join("\n") } : step;
    });
    const last = metas.length ? metas[metas.length - 1]!.time : r.cp.time;
    if (closing && residue.size) list.push({ ...base, id: r.cp.prompt, kind: "unrecorded", time: closing.time, since: last, text: "", files: residue });
    // Gaps: from what the timeline lists before, to the earliest state this prompt knows (its anchor, its derived
    // start, or the backup). The timeline drops those that change nothing.
    const gaps = new Map<string, [Side, Side]>([...r.gaps].map(([f, end]) => [f, [GAP, end]]));
    for (const c of chains) if (c.opens) gaps.set(c.abs, [GAP, sideOf(c.states[0]!)]);
    if (gaps.size) list.unshift({
        ...base, id: `${r.cp.prompt}:start`, kind: "unrecorded", time: r.cp.time, since: r.cp.time, text: "", files: gaps,
        note: "Changes of this prompt that no step records: shell edits without a recorded diff, or Claude's edits that could not be undone from a later state.",
    });
    return { session: r.main.session, prompt: r.cp.prompt, time: r.cp.time, text: r.main.prompts.get(r.cp.prompt) ?? "", steps: list };
}

// --- Snapshots (design: Prompt steps from hook snapshots) ---

/** A session's snapshot log. `key` changes whenever the log grows or is replaced; `gen` only when it is replaced. */
interface SessionLog { worktree: string; store: string; holds(abs: string): boolean; snaps: Snapshot[]; gen: number; key: string }

/** Log of each store, read from where the last read stopped (like scanTranscript). */
const logs = new Lru<string, { next: number; gen: number; snaps: Snapshot[] }>(1_000);
let generation = 0;

/**
 * The session's snapshot logs, one per repository that holds one (design: One view of the workspace); empty without
 * hooks. Each log is read from where the last read stopped.
 */
async function sessionLogs(t: Transcript, blobs: Blobs): Promise<SessionLog[]> {
    const out = await Promise.all(blobs.snapshotted(t.cwd, t.session).map(async (at): Promise<SessionLog | undefined> => {
        let c = logs.get(at.store);
        if (!c) logs.set(at.store, (c = { next: 0, gen: ++generation, snaps: [] }));
        const read = await readSnapshots(at.store, c.next).catch(() => undefined);
        if (!read) return undefined;
        if (read.reset) { c.snaps = []; c.gen = ++generation; }
        for (const x of read.snaps) c.snaps.push(x); // no spread: a first read may exceed the argument limit
        c.next = read.next;
        return c.snaps.length ? { ...at, snaps: c.snaps, gen: c.gen, key: `${c.gen}:${c.next}` } : undefined;
    }));
    return out.filter((l): l is SessionLog => !!l);
}

/** A hooked call with its step key, tagged like an edit (see tag). */
interface TaggedCall extends HookedCall { key: string; source: Transcript }

/**
 * Hooked calls of a prompt: main ones by offset in (cp.offset, next.offset), subagent ones by time in
 * [cp.time, next.time) among activeSubs. Each gets the step key of the last narration before it, as edits do.
 */
function promptCalls(t: Transcript, subs: Transcript[], cp: Checkpoint, next: Checkpoint | undefined): TaggedCall[] {
    // Main calls are in offset order: binary search for the first one after the checkpoint.
    const h = t.hooked;
    let a = 0, b = h.length;
    while (a < b) { const m = (a + b) >> 1; if (h[m]!.offset <= cp.offset) a = m + 1; else b = m; }
    const out: TaggedCall[] = [];
    for (let i = a; i < h.length && !(next && h[i]!.offset >= next.offset); i++)
        out.push({ ...h[i]!, key: `${t.file}\0${lastStart(t.narrations, cp.offset, h[i]!.offset)}`, source: t });
    for (const s of activeSubs(subs, cp.time, next?.time))
        for (const c of s.hooked) if (c.time >= cp.time && !(next && c.time >= next.time)) out.push({ ...c, key: `${s.file}\0${lastStart(s.narrations, -1, c.offset)}`, source: s });
    return out;
}

/** What a covered prompt takes from one of its session's logs. */
interface Cover { log: SessionLog; an: Log; span: PromptSpan; calls: TaggedCall[] }

/**
 * An Unrecorded changes row among the steps of a covered prompt. Its key never collides with a step key (which starts
 * with a transcript path): `\0after\0<step key>` holds the foreign intervals after a step (`\0after\0` at the
 * prompt's start), `\0multi\0<keys>` the intervals that calls of several steps share. `steps`: those steps, named in
 * the note.
 */
interface SnapRow { note: string; steps: TaggedCall[] }

/** Chains of a covered prompt's snapshotted files, with their rows, notes and closing states. */
interface SnapParts { chains: Chain[]; rows: Map<string, SnapRow>; notes: Map<string, string>; ends: Map<string, Side> }

const FOREIGN = "Changes made between Claude's tool calls: by hand, by a command running in the background, or by another session.";
const SHARED = "Changes made while calls of several steps ran at the same time:";
const isAfter = (key: string) => key.startsWith("\0after\0");

/**
 * Chains of a covered prompt for the files of the snapshotted worktree, built from intervals instead of a replay.
 * Each changing interval is one pseudo edit of every file it changes; the runs then go through segment as edits do.
 * `background`: the prompt's background commands, whose single candidate takes foreign intervals. undefined when
 * git fails (the store vanished): the prompt then keeps the replay.
 */
async function snapChains(c: Cover, background: Tagged[], main: Transcript, cp: Checkpoint, blobs: Blobs): Promise<SnapParts | undefined> {
    const { span } = c, spans = c.an.spans;
    const byCall = new Map(c.calls.map(x => [x.call, x]));
    const rows = new Map<string, SnapRow>();

    // 1. Owner of each changing interval, in log order. Times never decrease, so that fold order is log order. A
    //    foreign interval follows the owner of the last changing interval before it and takes its time.
    const owned: Omit<Tagged, "file">[] = [];
    let after: string | undefined, afterCall = "start", time = cp.time;
    for (let k = span.first; k < span.last; k++) {
        const iv = spans[k]!;
        if (iv.before === iv.after) continue;
        const open = iv.calls.map(x => byCall.get(x)!).sort(byTime); // all of this prompt (promptSpan checked), earliest first
        const keys = [...new Set(open.map(x => x.key))].sort();
        if (open.length && open[0]!.time > time) time = open[0]!.time;
        let key: string, call: string, source = main;
        if (keys.length === 1) ({ key, call, source } = open[0]!);
        else if (keys.length) {
            key = `\0multi\0${keys.join("\0\0")}`;
            call = `${cp.prompt}:multi:${open[0]!.call}`;
            rows.set(key, { note: SHARED, steps: keys.map(x => open.find(o => o.key === x)!) });
        } else {
            key = `\0after\0${after ?? ""}`;
            call = `${cp.prompt}:after:${afterCall}`;
            rows.set(key, { note: FOREIGN, steps: [] });
        }
        if (keys.length) { after = key; afterCall = open[open.length - 1]!.call; }
        owned.push({ key, call, time, source, offset: k, end: k });
    }

    // 2. Changed files of each changing interval, and of the closing one; their blobs are in the repository after it.
    const close = span.closing && spans[span.last]!.before !== spans[span.last]!.after ? spans[span.last]! : undefined;
    const pairs = owned.map(o => [spans[o.offset]!.before, spans[o.offset]!.after] as [string, string]);
    if (close) pairs.push([close.before, close.after]);
    let diffs: { abs: string; from: BlobId | null; to: BlobId | null }[][];
    try { diffs = await blobs.treeChanges(c.log.worktree, c.log.store, pairs); } catch { return undefined; }

    // 3. One chain per changed file: its states are the interval sides. Nothing is replayed, so no text is kept.
    const files = new Map<string, Chain>();
    const chainOf = (abs: string, from: BlobId | null): Chain => {
        let ch = files.get(abs);
        if (!ch) files.set(abs, ch = { abs, start: { derived: true, time: cp.time }, states: [from], edits: [], broken: false, text: undefined, undone: 0, early: [], opens: false });
        return ch;
    };
    owned.forEach((o, i) => {
        for (const d of diffs[i]!) {
            const ch = chainOf(d.abs, d.from);
            ch.states.push(d.to);
            ch.edits.push({ ...o, file: d.abs });
        }
    });

    // 4. Single candidate: the one step that ran background commands takes, in each file, the foreign intervals after
    //    its first background call that no other step's interval follows.
    const notes = new Map<string, string>();
    const cand = new Set(background.map(u => u.key)).size === 1 ? [...background].sort(byTime)[0] : undefined;
    const from = cand ? Math.min(...background.map(u => c.an.lines.get(u.call)?.last ?? Infinity)) : Infinity;
    if (cand && from < Infinity) for (const ch of files.values()) {
        for (let j = ch.edits.length - 1; j >= 0; j--) {
            const e = ch.edits[j]!;
            if (e.key === cand.key) continue;
            if (!isAfter(e.key)) break;
            if (e.offset < from) continue;
            ch.edits[j] = { ...e, key: cand.key, call: cand.call, source: cand.source };
            notes.set(cand.key, CANDIDATE);
        }
    }

    // 5. Closing: each file's state at the next prompt's first snapshot, the end side of its Unrecorded changes.
    //    Without it, the caller closes the prompt against the next checkpoint, as in the replay.
    const ends = new Map<string, Side>();
    if (span.closing) {
        for (const ch of files.values()) ends.set(ch.abs, sideOf(ch.states[ch.states.length - 1]!));
        for (const d of close ? diffs[owned.length]! : []) { chainOf(d.abs, d.from); ends.set(d.abs, sideOf(d.to)); }
    }
    return { chains: [...files.values()], rows, notes, ends };
}

/**
 * Chains of every log that covers a prompt, merged (design: One view of the workspace). Row keys of several logs
 * coincide only for the same meaning (foreign intervals after one step, or calls of the same steps), so their rows
 * merge too. `coverOf`: the cover whose chains a file takes, undefined for a file that keeps the replay (no covering
 * log holds it, or git failed for its log). `trees`: store → first snapshot tree of each cover that succeeded.
 * undefined when no cover succeeded.
 */
interface SnapAll extends SnapParts { coverOf(abs: string): Cover | undefined; trees: Map<string, string> }

async function snapAll(covers: Cover[], background: Tagged[], main: Transcript, cp: Checkpoint, blobs: Blobs): Promise<SnapAll | undefined> {
    const parts = await Promise.all(covers.map(c => snapChains(c, background, main, cp, blobs)));
    const ok = covers.filter((_, i) => parts[i]);
    if (!ok.length) return undefined;
    const done = parts.filter((p): p is SnapParts => !!p);
    return {
        chains: done.flatMap(p => p.chains),
        rows: new Map(done.flatMap(p => [...p.rows])),
        notes: new Map(done.flatMap(p => [...p.notes])),
        ends: new Map(done.flatMap(p => [...p.ends])),
        coverOf: abs => ok.find(c => c.log.holds(abs)),
        trees: new Map(ok.map(c => [c.log.store, c.log.snaps[c.span.first]!.tree])),
    };
}

// --- Closed prompts ---

/**
 * A checkpoint's files plus those that only the next checkpoint lists. Claude Code may never write the file list of a
 * prompt; the files it tracked then first appear in the next checkpoint, as version v. Their state at this prompt's
 * start is then:
 * - version v-1, if that backup was made during this prompt (backups are written once: their mtime is their time,
 *   and edits made before it are undone from it);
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
            if (prev && st && st.mtimeMs >= Date.parse(cp.time)) files.set(f, { backup: prev, time: new Date(st.mtimeMs).toISOString() });
        } else if (created.has(f)) files.set(f, { backup: null, time: cp.time });
    }
    return files;
}

/**
 * A prompt followed by another checkpoint: immutable, since later subagent edits belong to later prompts.
 * Files without a recorded start are derived from `anchorOf` (their state at the next checkpoint). Returns the
 * prompt's boundary too. `covers`: the logs that cover the prompt. The files of each snapshotted worktree then take
 * their chains from the snapshots, and `trees` (each log's first snapshot) is their boundary instead.
 */
async function closedPrompt(t: Transcript, subs: Transcript[], cp: Checkpoint, next: Checkpoint, blobs: Blobs, anchorOf: (abs: string, end: number) => Promise<Anchor | undefined>, covers: Cover[]): Promise<{ rec: PromptRec; bounds: Map<string, Boundary>; trees: Map<string, string> }> {
    const active = activeSubs(subs, cp.time, next.time);
    const inPrompt = (e: Tagged) => e.time >= cp.time && e.time < next.time;
    const results = [
        ...await tagUnknowns(t, rangesIn(t.unknowns, 0, cp.offset, next.offset), cp.offset),
        ...(await Promise.all(active.map(s => tagUnknowns(s, s.unknowns, -1)))).flat().filter(inPrompt),
    ];
    // Covered: only background commands still leave unrecorded changes, and the recorded payloads of the
    // snapshotted files are left out.
    const snap = await snapAll(covers, results.filter(u => u.background), t, cp, blobs);
    const held = (f: string) => !!snap?.coverOf(f);
    const unknowns = snap ? results.filter(u => u.background) : results;
    const edits = [
        ...await tag(t, t, rangesIn(t.edits, 0, cp.offset, next.offset), cp.offset),
        ...(await Promise.all(active.map(s => tag(t, s, s.edits, -1)))).flat().filter(inPrompt),
    ].filter(e => !held(e.file));
    const starts = await withUnlisted(t, cp, next, new Set(edits.filter(e => e.created).map(e => e.file)));
    // Files known at both ends; hashing both backups in one call also caches the start for startChain. A snapshotted
    // file needs the next checkpoint only when the snapshots do not close the prompt.
    const edited = new Set(edits.map(e => e.file));
    const snapped = new Set(snap?.chains.map(c => c.abs));
    const ends = new Map<string, Side>();
    await Promise.all([...starts].map(async ([f, s]) => {
        const n = next.files.get(f);
        const c = snap?.coverOf(f);
        if (c && (c.span.closing || !snapped.has(f))) return;
        if (!n || !blobs.owns(f) || (s.backup === n.backup && !edited.has(f) && !snapped.has(f))) return;
        const want = [s.backup, n.backup].filter((b): b is string => b !== null);
        const ids = await blobs.backups(f, want);
        if (ids.every(Boolean)) ends.set(f, n.backup === null ? null : { blob: ids[want.length - 1]! });
    }));
    const r = newReplay("", t, cp);
    const resolve = async (first: Map<string, Tagged>) => new Map([...first.keys()].filter(f => ends.has(f)).map(f => [f, starts.get(f)!]));
    // Files known at both ends replay forward; files without a start are derived and end at their anchor.
    const orphans = new Map<string, Tagged[]>();
    await feed(r, edits.filter(e => ends.has(e.file) || !starts.has(e.file)), resolve, blobs, orphans);
    await deriveOrphans(r, orphans, f => anchorOf(f, Date.parse(next.time)), blobs);
    for (const f of orphans.keys()) { const c = r.chains.get(f); if (c) ends.set(f, sideOf(c.states[c.states.length - 1]!)); }
    // Files without recorded edits: their whole change is unrecorded.
    await Promise.all([...ends.keys()].filter(f => !r.chains.has(f) && !held(f)).map(async f => r.chains.set(f, (await startChain(f, starts.get(f)!, [], blobs))?.chain ?? null)));
    const endOf = (f: string) => (snap?.coverOf(f)?.span.closing ? snap.ends.get(f) : ends.get(f));
    const rec = await build(r, endOf, false, next, unknowns, snap);
    return { rec, bounds: boundary(r, starts), trees: snap?.trees ?? new Map() };
}

// --- The last prompt ---

/** Replay of each session's last prompt, fed incrementally. Idle ones keep blob ids only (their texts are dropped). */
const live = new Lru<string, Replay>(500);

/**
 * The last prompt: edits after its checkpoint (main transcript by offset, subagents by time). A refresh reads only
 * new edit ranges. Files the checkpoint does not list start at the backup made during this prompt, or absent for a
 * file Claude created; other files are derived once from the disk, when they first appear. Busy: the newest step is
 * Current and ends at the disk. Idle: steps end at their last edits. Returns the prompt's boundary too.
 */
async function lastPrompt(t: Transcript, subs: Transcript[], cp: Checkpoint, busy: boolean, blobs: Blobs, covers: Cover[]): Promise<{ rec: PromptRec; bounds: Map<string, Boundary>; trees: Map<string, string> }> {
    // Covered (see closedPrompt): the replay leaves the snapshotted files out, so it restarts when coverage changes.
    // No candidate: like the replay, a live prompt has no closing Unrecorded changes to give it.
    const snap = await snapAll(covers, [], t, cp, blobs);
    const held = (f: string) => !!snap?.coverOf(f);
    const key = `${cp.offset}\0${blobs.key}\0${[...snap?.trees.keys() ?? []].join("\0")}`;
    let r = live.get(t.file);
    if (!r || r.key !== key || (r.read.get(t.file) ?? 0) > t.edits.length) live.set(t.file, r = newReplay(key, t, cp));
    r.cp = cp; // later checkpoint lines of the same prompt add files
    const from = (s: Transcript) => r!.read.get(s.file) ?? 0;
    const edits = [
        ...await tag(t, t, rangesIn(t.edits, from(t), cp.offset, Infinity), cp.offset),
        ...(await Promise.all(activeSubs(subs, cp.time, undefined).map(s => tag(t, s, rangesIn(s.edits, from(s), -1, Infinity), -1))))
            .flat().filter(e => e.time >= cp.time),
    ].filter(e => !held(e.file));
    for (const s of [t, ...subs]) r.read.set(s.file, s.edits.length);
    const resolve = async (first: Map<string, Tagged>) => {
        const out = new Map<string, Tracked>();
        const unlisted = [...first.keys()].filter(f => { const s = cp.files.get(f); if (s) out.set(f, s); return !s; });
        const found = await latestBackups(t.session, unlisted, Date.parse(cp.time));
        for (const f of unlisted) {
            const backup = found.get(f);
            if (backup || first.get(f)!.created) out.set(f, backup ?? { backup: null, time: cp.time });
        }
        return out;
    };
    const orphans = new Map<string, Tagged[]>();
    await feed(r, edits, resolve, blobs, orphans);
    await deriveOrphans(r, orphans, f => readAnchor(f, f, blobs, t.mtime), blobs);
    const rec = await build(r, () => (busy ? DISK : undefined), busy, undefined, [], snap);
    const bounds = boundary(r, cp.files);
    // Idle: drop every text; the boundary keeps its own references for this rebuild only.
    if (!busy) {
        for (const c of r.chains.values()) if (c) c.text = undefined;
        for (const f of r.derived.keys()) r.derived.set(f, undefined);
    }
    return { rec, bounds, trees: snap?.trees ?? new Map() };
}

// --- Sessions ---

/**
 * Closed prompts, keyed by their bounds, with the part of their boundary that their checkpoint does not list (derived
 * starts stored as unknown: their texts are not kept) and their first snapshot tree when covered. Per-session results
 * while the transcripts, the snapshot log and the busy state are unchanged.
 */
const closed = new Lru<string, { rec: PromptRec; extra: Map<string, Tracked | undefined>; trees: Map<string, string> }>(5_000);
const sessions = new Lru<string, { key: string; prompts: PromptRec[]; transcript: Transcript }>(1_000);

export async function rebuildSession(file: string, busy: boolean, blobs: Blobs): Promise<{ prompts: PromptRec[]; transcript: Transcript }> {
    const t = await scanTranscript(file);
    const subs = await Promise.all((await subagentTranscripts(file)).map(scanTranscript));
    const logs = await sessionLogs(t, blobs);
    const key = [busy, t.offset, ...subs.map(s => s.offset), blobs.key, ...logs.map(l => l.key)].join(":");
    const hit = sessions.get(file);
    if (hit?.key === key) return hit;

    // Snapshots: the calls of a busy session's live prompt may still be running. Each log is analyzed on its own.
    const cps = [...t.checkpoints].sort(byTime);
    const callsOf = (k: number) => (logs.length ? promptCalls(t, subs, cps[k]!, cps[k + 1]) : []);
    const lastCalls = cps.length ? callsOf(cps.length - 1) : [];
    const running = new Set(busy ? lastCalls.map(c => c.call) : []);
    const ans = logs.map(l => readLog(l.snaps, running));

    // Newest prompt first: each prompt's boundary is the anchor of the prompt before it. A file that no later prompt
    // knows is anchored at the first snapshot tree of the newest covered prompt so far in the log that holds it (a
    // snapshotted file), else at the disk. Anchors resolve lazily, so only derived files read anything.
    const prompts: PromptRec[] = [];
    const anchors = new Map<string, Boundary>();
    const trees = new Map<string, string>(); // store → first tree of the newest covered prompt so far
    const logOf = (f: string, among: Map<string, string>) => logs.find(l => among.has(l.store) && l.holds(f));
    const anchorOf = async (f: string, end: number): Promise<Anchor | undefined> => {
        if (!anchors.has(f)) {
            const l = logOf(f, trees);
            return l ? blobs.treeAnchor(l.worktree, l.store, trees.get(l.store)!, f) : readAnchor(f, f, blobs, end);
        }
        const a = anchors.get(f);
        return !a || "blob" in a ? a : a.backup === null ? { blob: null, text: null } : readAnchor(f, a.backup, blobs, end);
    };
    let later: Set<string> | undefined; // hooked calls of the prompt after this one
    for (let k = cps.length - 1; k >= 0; k--) {
        const cp = cps[k]!, next = cps[k + 1];
        const calls = next ? callsOf(k) : lastCalls, ids = new Set(calls.map(c => c.call));
        const covers: Cover[] = [];
        if (calls.length) logs.forEach((log, i) => {
            const span = promptSpan(ans[i]!, ids, later, !next && busy);
            if (span) covers.push({ log, an: ans[i]!, span, calls });
        });
        later = ids;
        let rec: PromptRec, bounds: Map<string, Boundary>, first: Map<string, string>;
        if (next) {
            // File counts: later checkpoint lines of a prompt add files. A span is fixed once the log has the next
            // prompt's lines, unless the log is replaced.
            const spans = covers.map(c => [c.log.store, c.log.gen, c.span.first, c.span.last, c.span.closing].join(":"));
            const ck = [file, cp.offset, next.offset, cp.files.size, next.files.size, blobs.key, ...spans].join("\0");
            const hit = closed.get(ck);
            if (hit) {
                ({ rec, trees: first } = hit);
                bounds = new Map<string, Boundary>([...cp.files, ...hit.extra]);
            } else {
                ({ rec, bounds, trees: first } = await closedPrompt(t, subs, cp, next, blobs, anchorOf, covers));
                const extra = new Map<string, Tracked | undefined>();
                for (const [f, b] of bounds) if (b !== cp.files.get(f)) extra.set(f, b && "blob" in b ? undefined : b);
                closed.set(ck, { rec, extra, trees: first });
            }
        } else ({ rec, bounds, trees: first } = await lastPrompt(t, subs, cp, busy, blobs, covers));
        // A covered prompt's first snapshot replaces what later prompts knew of the files its log snapshots.
        if (first.size) {
            for (const f of anchors.keys()) if (logOf(f, first)) anchors.delete(f);
            for (const [store, tree] of first) trees.set(store, tree);
        }
        for (const [f, b] of bounds) if (!logOf(f, first)) anchors.set(f, b);
        // Prompts without steps stay: a follow-up such as "yes, do it" takes its name from the prompt before it.
        prompts.push(rec);
    }
    prompts.reverse();
    const entry = { key, prompts, transcript: t };
    sessions.set(file, entry);
    return entry;
}
