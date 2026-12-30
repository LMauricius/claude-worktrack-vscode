import { promises as fs } from "fs";
import * as path from "path";
import { agentDescription, backupPath, latestBackups, subagentTranscripts } from "../records/locate";
import { byTime, readEdits, readNarrations, readUnknowns, scanTranscript, type Checkpoint, type Hunk, type RecordedEdit, type Tracked, type Transcript } from "../records/transcript";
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
 * - A file without a recorded start (most files that only shell commands touch) gets one by undoing its edits from its
 *   anchor: its state at the next prompt's start, or the disk (design: Shell edits in steps). Sessions are therefore
 *   rebuilt newest prompt first.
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

/** A file's state at a prompt boundary. null: the file is absent. */
interface Anchor { blob: BlobId | null; text: string | null }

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

/** A file's text as an anchor: absent when it does not exist, undefined when unreadable, not UTF-8 or not owned. */
async function readAnchor(abs: string, file: string, blobs: Blobs): Promise<Anchor | undefined> {
    let buf: Buffer;
    try { buf = await fs.readFile(file); } catch (e: any) { return e?.code === "ENOENT" && file === abs ? { blob: null, text: null } : undefined; }
    let text: string;
    try { text = UTF8.decode(buf); } catch { return undefined; }
    const blob = await blobs.text(abs, text);
    return blob === undefined ? undefined : { blob, text };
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
async function tagUnknowns(src: Transcript, ranges: number[], floor: number): Promise<Tagged[]> {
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
 * first. Only one text is held at a time. Returns the chain and its start, which is the anchor of the prompt before.
 */
async function derive(abs: string, edits: Tagged[], anchor: Anchor, time: string, blobs: Blobs): Promise<{ chain: Chain; start: Anchor } | undefined> {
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
    const chain: Chain = { abs, start: { derived: true, time }, states, edits: list.map(strip), broken: false, text: anchor.text ?? "" };
    return { chain, start: { blob: states[0]!, text } };
}

/**
 * Replay a chain again from its start, in time order, reading its payloads once more. A derived chain is derived
 * again from the disk (only the live prompt resets chains); its new start is returned.
 * Why: a late subagent write older than the file's newest edit, or a dropped text, leaves no state to continue from.
 */
async function resetChain(main: Transcript, chain: Chain, blobs: Blobs): Promise<Anchor | undefined> {
    const edits = await withPayloads(main, chain.abs, chain.edits);
    const broken = { states: chain.states.slice(0, 1), edits: [] as Tagged[], broken: true, text: undefined };
    if ("derived" in chain.start) {
        const anchor = await readAnchor(chain.abs, chain.abs, blobs);
        const d = anchor && (await derive(chain.abs, edits, anchor, chain.start.time, blobs));
        Object.assign(chain, d ? d.chain : { ...broken, edits: edits.map(strip) });
        return d?.start;
    }
    Object.assign(chain, (await startChain(chain.abs, chain.start, blobs)) ?? { ...broken, start: chain.start });
    for (const e of edits) await apply(chain, e, blobs);
    return undefined;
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
    /** Derived start of each derived chain; undefined once its text is dropped (an idle session). */
    derived: Map<string, Anchor | undefined>;
}

const newReplay = (key: string, main: Transcript, cp: Checkpoint): Replay =>
    ({ key, main, cp, read: new Map(), chains: new Map(), texts: new Map(), derived: new Map() });

/**
 * Feed new edits (any order) into a replay. New files get their start side from `resolve` (first edit per file).
 * An edit older than its file's newest one, or one for a dropped text, makes the file replay again from the start.
 * Owned new files that `resolve` gives no start are collected in `orphans` with their edits, for the caller to
 * derive; without `orphans` they are left out.
 */
async function feed(r: Replay, edits: Tagged[], resolve: (first: Map<string, Tagged>) => Promise<Map<string, Tracked>>, blobs: Blobs, orphans?: Map<string, Tagged[]>): Promise<void> {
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
        if (!s && orphans) orphans.set(f, []);
        else r.chains.set(f, (s && (await startChain(f, s, blobs))) ?? null);
    }));
    // Per file, in time order; files replay in parallel.
    const byFile = new Map<string, Tagged[]>();
    for (const e of edits) push(byFile, e.file, e);
    await Promise.all([...byFile].map(async ([f, list]) => {
        const chain = r.chains.get(f);
        if (!chain) { orphans?.get(f)?.push(...list); return; }
        let reset = chain.text === undefined && !chain.broken;
        for (const e of list) {
            if (e.time < chain.start.time) continue; // made before the file's start state was recorded
            if (!reset && chain.edits.length && e.time < chain.edits[chain.edits.length - 1]!.time) reset = true;
            if (reset) chain.edits.push(strip(e));
            else await apply(chain, e, blobs);
        }
        if (!reset) return;
        const start = await resetChain(r.main, chain, blobs);
        if ("derived" in chain.start) r.derived.set(f, start);
    }));
}

/** Derive the chains of orphans (see feed) from their anchors. A file that cannot be derived is left out. */
async function deriveOrphans(r: Replay, orphans: Map<string, Tagged[]>, anchorOf: (abs: string) => Promise<Anchor | undefined>, blobs: Blobs): Promise<void> {
    await Promise.all([...orphans].map(async ([f, list]) => {
        const anchor = await anchorOf(f);
        const d = anchor && (await derive(f, list, anchor, r.cp.time, blobs));
        r.chains.set(f, d ? d.chain : null);
        r.derived.set(f, d?.start);
    }));
}

/**
 * What a prompt knows of each file at its start: `base` (the start sides it resolved), overridden by its chains.
 * Why: these are the anchors of the prompt before it. A file left out is unknown, so no earlier prompt derives it.
 */
function boundary(r: Replay, base: Map<string, Tracked>): Map<string, Boundary> {
    const out = new Map<string, Boundary>(base);
    for (const [f, c] of r.chains) out.set(f, !c ? undefined : "derived" in c.start ? r.derived.get(f) : c.start);
    return out;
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

/**
 * Steps of a replay, in fold order (first edit). `closing`: the next checkpoint, which adds Unrecorded changes.
 * `unknowns`: the prompt's results whose changes went unrecorded. When they all ran during one step (the single
 * candidate), that step takes the Unrecorded changes of each file that no later step owns, with a note.
 */
async function build(r: Replay, endOf: (abs: string) => Side | undefined, busy: boolean, closing: Checkpoint | undefined, unknowns: Tagged[] = []): Promise<PromptRec> {
    const chains = [...r.chains.values()].filter((c): c is Chain => !!c);
    const candidate = closing && new Set(unknowns.map(u => u.key)).size === 1 ? [...unknowns].sort(byTime)[0] : undefined;
    // Fold order: steps by their first edit (or the candidate's first action), ties by transcript position.
    const metas = [...chains.flatMap(c => c.edits), ...(candidate ? [candidate] : [])].sort((a, b) => byTime(a, b) || a.offset - b.offset);
    const order = new Map<string, number>(), firsts = new Map<string, Tagged>();
    for (const m of metas) if (!order.has(m.key)) { order.set(m.key, order.size); firsts.set(m.key, m); }
    await readTexts(r, firsts);
    const current = busy ? [...order.keys()].pop() : undefined;
    const name = (key: string) => nameFor(r.texts.get(key) ?? "", undefined, []);

    const base = { session: r.main.session, prompt: r.cp.prompt, current: false, note: undefined };
    const steps = new Map<string, StepRec>(), notes = new Map<string, string[]>(), residue = new Map<string, [Side, Side]>();
    const stepOf = (key: string): StepRec => {
        let step = steps.get(key);
        if (!step) steps.set(key, step = { ...base, id: firsts.get(key)!.call, kind: "edits", time: firsts.get(key)!.time, text: r.texts.get(key) ?? "", files: new Map(), current: key === current });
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
        if (moved) push(notes, candidate.key, "Holds changes that no record explains; this step ran the only command whose changes were not recorded.");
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

/**
 * A prompt followed by another checkpoint: immutable, since later subagent edits belong to later prompts.
 * Files without a recorded start are derived from `anchorOf` (their state at the next checkpoint). Returns the
 * prompt's boundary too.
 */
async function closedPrompt(t: Transcript, subs: Transcript[], cp: Checkpoint, next: Checkpoint, blobs: Blobs, anchorOf: (abs: string) => Promise<Anchor | undefined>): Promise<{ rec: PromptRec; bounds: Map<string, Boundary> }> {
    const active = activeSubs(subs, cp.time, next.time);
    const inPrompt = (e: Tagged) => e.time >= cp.time && e.time < next.time;
    const edits = [
        ...await tag(t, t, rangesIn(t.edits, 0, cp.offset, next.offset), cp.offset),
        ...(await Promise.all(active.map(s => tag(t, s, s.edits, -1)))).flat().filter(inPrompt),
    ];
    const unknowns = [
        ...await tagUnknowns(t, rangesIn(t.unknowns, 0, cp.offset, next.offset), cp.offset),
        ...(await Promise.all(active.map(s => tagUnknowns(s, s.unknowns, -1)))).flat().filter(inPrompt),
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
    // Files known at both ends replay forward; files without a start are derived and end at their anchor.
    const orphans = new Map<string, Tagged[]>();
    await feed(r, edits.filter(e => ends.has(e.file) || !starts.has(e.file)), resolve, blobs, orphans);
    await deriveOrphans(r, orphans, anchorOf, blobs);
    for (const f of orphans.keys()) { const c = r.chains.get(f); if (c) ends.set(f, sideOf(c.states[c.states.length - 1]!)); }
    // Files without recorded edits: their whole change is unrecorded.
    await Promise.all([...ends.keys()].filter(f => !r.chains.has(f)).map(async f => r.chains.set(f, (await startChain(f, starts.get(f)!, blobs)) ?? null)));
    return { rec: await build(r, f => ends.get(f), false, next, unknowns), bounds: boundary(r, starts) };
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
async function lastPrompt(t: Transcript, subs: Transcript[], cp: Checkpoint, busy: boolean, blobs: Blobs): Promise<{ rec: PromptRec; bounds: Map<string, Boundary> }> {
    const key = `${cp.offset}\0${blobs.key}`;
    let r = live.get(t.file);
    if (!r || r.key !== key || (r.read.get(t.file) ?? 0) > t.edits.length) live.set(t.file, r = newReplay(key, t, cp));
    r.cp = cp; // later checkpoint lines of the same prompt add files
    const from = (s: Transcript) => r!.read.get(s.file) ?? 0;
    const edits = [
        ...await tag(t, t, rangesIn(t.edits, from(t), cp.offset, Infinity), cp.offset),
        ...(await Promise.all(activeSubs(subs, cp.time, undefined).map(s => tag(t, s, rangesIn(s.edits, from(s), -1, Infinity), -1))))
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
    const orphans = new Map<string, Tagged[]>();
    await feed(r, edits, resolve, blobs, orphans);
    await deriveOrphans(r, orphans, f => readAnchor(f, f, blobs), blobs);
    const rec = await build(r, () => (busy ? DISK : undefined), busy, undefined);
    const bounds = boundary(r, cp.files);
    // Idle: drop every text; the boundary keeps its own references for this rebuild only.
    if (!busy) {
        for (const c of r.chains.values()) if (c) c.text = undefined;
        for (const f of r.derived.keys()) r.derived.set(f, undefined);
    }
    return { rec, bounds };
}

// --- Sessions ---

/**
 * Closed prompts, keyed by their bounds, with the part of their boundary that their checkpoint does not list (derived
 * starts stored as unknown: their texts are not kept). Per-session results while the transcripts and the busy state
 * are unchanged.
 */
const closed = new Lru<string, { rec: PromptRec; extra: Map<string, Tracked | undefined> }>(5_000);
const sessions = new Lru<string, { key: string; prompts: PromptRec[]; transcript: Transcript }>(1_000);

export async function rebuildSession(file: string, busy: boolean, blobs: Blobs): Promise<{ prompts: PromptRec[]; transcript: Transcript }> {
    const t = await scanTranscript(file);
    const subs = await Promise.all((await subagentTranscripts(file)).map(scanTranscript));
    const key = [busy, t.offset, ...subs.map(s => s.offset), blobs.key].join(":");
    const hit = sessions.get(file);
    if (hit?.key === key) return hit;

    // Newest prompt first: each prompt's boundary is the anchor of the prompt before it. A file that no later prompt
    // knows is anchored at the disk. Anchors resolve lazily, so only derived files read anything.
    const cps = [...t.checkpoints].sort(byTime);
    const prompts: PromptRec[] = [];
    const anchors = new Map<string, Boundary>();
    const anchorOf = async (f: string): Promise<Anchor | undefined> => {
        if (!anchors.has(f)) return readAnchor(f, f, blobs);
        const a = anchors.get(f);
        return !a || "blob" in a ? a : a.backup === null ? { blob: null, text: null } : readAnchor(f, a.backup, blobs);
    };
    for (let k = cps.length - 1; k >= 0; k--) {
        const cp = cps[k]!, next = cps[k + 1];
        let rec: PromptRec, bounds: Map<string, Boundary>;
        if (next) {
            // File counts: later checkpoint lines of a prompt add files.
            const ck = [file, cp.offset, next.offset, cp.files.size, next.files.size, blobs.key].join("\0");
            const hit = closed.get(ck);
            if (hit) {
                rec = hit.rec;
                bounds = new Map<string, Boundary>([...cp.files, ...hit.extra]);
            } else {
                ({ rec, bounds } = await closedPrompt(t, subs, cp, next, blobs, anchorOf));
                const extra = new Map<string, Tracked | undefined>();
                for (const [f, b] of bounds) if (b !== cp.files.get(f)) extra.set(f, b && "blob" in b ? undefined : b);
                closed.set(ck, { rec, extra });
            }
        } else ({ rec, bounds } = await lastPrompt(t, subs, cp, busy, blobs));
        for (const [f, b] of bounds) anchors.set(f, b);
        if (rec.steps.length) prompts.push(rec);
    }
    prompts.reverse();
    const entry = { key, prompts, transcript: t };
    sessions.set(file, entry);
    return entry;
}
