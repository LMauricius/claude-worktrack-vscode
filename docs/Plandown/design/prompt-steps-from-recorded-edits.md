# [Design] Prompt steps from recorded edits
    done: true

How each prompt is split into steps, as [Feature] Prompt steps specifies. Units of work stay deferred, but the data below already carries what they need.

Implements:
- [Feature] Prompt steps
- [Behavior] One step per intent
- [Behavior] Edits that cannot be split
- [Behavior] Unrecorded changes
- [Behavior] Steps while Claude is working

## Decisions

| Topic | Choice |
|---|---|
| Step | The edits after one Claude text block (narration), up to the next text block of the same transcript. Edits before the first narration of a prompt form an opening step. |
| Broken chain (hunk mismatch at edit k of file f) | Only f degrades: its change, from the start of the broken run to the prompt's end, goes to that run's step, with a note. |
| Residue (replay end ≠ next checkpoint) | A separate **Unrecorded changes** leaf (origin hand) at the end of the prompt. |
| Busy prompt | Its steps are replayed live, and incrementally. The last step is **Current**: its files end at the disk. |
| Hashing | Each replayed state costs one `git hash-object` process. A bounded cache keyed by path and content hash makes every later refresh free. The largest real project measured (about 200 edits) takes about one second when nothing is cached. |
| Step names | The first sentence of the narration, through `nameFor`, without openers and markdown emphasis. An opening step takes the prompt's text. |
| Subagent opening step | Named after the subagent's task: the `description` in `<agent>.meta.json`, next to its transcript. |
| Unit of work | No field yet. The step key already holds the transcript, so the level can be added without changing the replay. |

## Flow

```mermaid
flowchart TD
    S[scanTranscript: checkpoints, prompts, edit ranges, narration ranges] --> P[per prompt: cp .. next]
    P --> E[tag: main edits by offset, subagent edits by time, each tagged with its step key]
    E --> C[feed: per-file chain replay from the cp backup]
    C --> G[segment: runs per step, tail merge on break or order violation]
    G --> H[Blobs: hash each state once, keep only blob ids]
    H --> R[PromptRec: steps + Unrecorded changes]
    R --> T[timeline: session, prompt, step, file rows]
    T --> K[pick engine and marks unchanged]
```

## Data model

### `records/transcript.ts`

```ts
export interface Transcript {
    // ...unchanged fields
    /** Byte ranges [start, end) of assistant text lines (narrations). Each content block is its own small line. */
    narrations: number[];
    /** Time of the first user line: a subagent's edits cannot be older. */
    started: string | undefined;
}

/** One recorded edit (adds the call id and where it sits). */
export interface RecordedEdit {
    file: string; time: string; content?: string; hunks?: Hunk[]; created?: boolean;
    /** tool_use_id of the call. Stable, so it names step rows. */
    call: string;
    /** Byte range [offset, end) of the result line: places the edit after its narration, and lets it be read again. */
    offset: number; end: number;
}

/**
 * Read the lines in `ranges` and hand each parsed line to `fn`.
 * Why: readEdits and readNarrations share the open/read/parse loop; payloads are only parsed on demand (pitfalls).
 */
async function readRanges(file: string, ranges: number[], fn: (d: any, start: number) => void): Promise<void> {}

/** Text of narration lines (first 2000 chars each), in range order. Unparseable lines give "". */
export async function readNarrations(file: string, ranges: number[]): Promise<string[]> {}
```

The scan gains one branch: a line holding both `"type":"assistant","uuid"` and `"role":"assistant","content":[{"type":"text"` is kept as a range (it is not decoded). Both are needed, since request blob lines (`"type":"api-request-blob"`) repeat the text blocks of assistant messages. Quotes inside JSON strings are escaped, so these patterns only match the structure itself. Verified on real transcripts: every text, thinking and tool_use block is written as its own line.

### `model/blobs.ts` (new)

```ts
/**
 * Side resolution, injected into rebuild so that it stays free of git (testable) and keeps only blob ids.
 * `owner` moves here from timeline.ts. Every cache is an Lru (pitfalls).
 */
export interface Blobs {
    /** Changes with the worktree list. Cached prompts are keyed by it, since ownership may change. */
    readonly key: string;
    /** Whether a worktree can stage the path. Files no worktree owns are never replayed. */
    owns(abs: string): boolean;
    /** Blob ids of backup copies, filtered as `abs` (one hash-object per call). undefined: outside every worktree or vanished. */
    backups(abs: string, files: string[]): Promise<(BlobId | undefined)[]>;
    /** Blob id of replayed text, filtered as `abs`. Cached by path + sha1(text). */
    text(abs: string, text: string): Promise<BlobId | undefined>;
}

export function owner(worktrees: Worktree[], abs: string): { wt: Worktree; rel: string } | undefined {}
export function blobStore(worktrees: Worktree[]): Blobs {}
```

### `model/rebuild.ts`

```ts
/** A side of a change: a stored blob, the working file, or absent. Content strings no longer leave rebuild. */
export type Side = { blob: BlobId } | { disk: true } | null;

export interface StepRec {
    /** Stable: the first edit's call id; the prompt's uuid for Unrecorded changes. */
    id: string;
    session: string;
    prompt: string;
    kind: "edits" | "unrecorded";
    /** First edit's time (fold order); the next checkpoint's time for Unrecorded changes. */
    time: string;
    /** Narration text, or for an opening step the prompt text (main transcript) or the subagent's task. */
    text: string;
    /** Absolute path → [before, after]. At most one change per path (fold order needs it, see Segments). */
    files: Map<string, [Side, Side]>;
    current: boolean;
    note: string | undefined;
}

export interface PromptRec { session: string; prompt: string; time: string; text: string; steps: StepRec[] }

export async function rebuildSession(file: string, busy: boolean, blobs: Blobs): Promise<{ prompts: PromptRec[]; transcript: Transcript }> {
    // 1. Scan main + subagent transcripts (incremental, unchanged).
    // 2. Per checkpoint cp with successor next: closedPrompt(), cached by (file, cp.offset, next.offset).
    //    A closed prompt is immutable: a subagent edit after next.time belongs to a later prompt.
    // 3. The last checkpoint: lastPrompt() (live, incremental).
}
```

## Algorithm

### Edits of a prompt

```ts
/**
 * Edits of [cp, next): main edits between the two checkpoint offsets, subagent edits with cp.time <= time < next.time
 * (only subagents written since cp.time and started before next.time are read). Each edit is tagged with its step key
 * `${transcript}\0${narration index, or -1}`: the last narration of the same transcript before the edit's offset, and
 * after cp.offset for the main transcript. Sorted by time (stable).
 */
async function tag(main: Transcript, src: Transcript, ranges: number[], floor: number): Promise<Tagged[]> {}
```

### Chain replay per file

```ts
/**
 * One file's replay: states s0..sk as blob ids (via blobs.text), up to the first edit that did not apply. Only the
 * newest text is held in memory. The start side follows the earlier rules: withUnlisted for closed prompts, and for
 * the last prompt the checkpoint's files, the backup made during the prompt, or absent for a file Claude created.
 */
interface Chain { abs: string; start: Tracked; states: (BlobId | null)[]; edits: Tagged[]; broken: boolean; text: string | undefined }

/** Feed new edits into a prompt's replay; a closed prompt is fed once, the last prompt on every refresh. */
async function feed(r: Replay, edits: Tagged[], resolve: StartResolver, blobs: Blobs): Promise<void> {}
```

### Segments

Steps fold in the order of their first edit. So, for every file, a step may own at most one change, and the owners must come in fold order. `segment` enforces this for the edits of one file:

1. Group consecutive edits of the same step into runs.
2. Each valid run gives its step one exact change (state before the run → state after it).
3. The first run that breaks (a hunk did not apply) or whose step does not come later in fold order (an interleaved subagent, a step seen before) ends the exact part. The previous valid run, or the broken run itself, absorbs everything from its own start to the end side as one change. Its note names the absorbed steps or the failed replay (pitfalls: merge neighboring changes into one, never guess).
4. With no merged tail, a final state that differs from the end side leaves a residue: state sn → end side, owned by **Unrecorded changes**.

The end side is the next checkpoint's backup (closed prompt), the disk (busy last prompt), or unknown (idle last prompt: there is no residue). With an unknown end, a tail after a failed replay ends at the disk with a note, as before; a tail of interleaved steps ends at the last replayed state, which is exact.

```ts
/** Per-file changes by step, the residue, and notes. Pure: no I/O. `current` (busy) ends at the disk. */
function segment(chain: Chain, end: Side | undefined, order: Map<string, number>, current: string | undefined, name: (key: string) => string): Segmented {}
```

### Busy and idle last prompt

```ts
/**
 * The last prompt, replayed incrementally. Live state per session: per file its chain, plus the edit ranges read of
 * each transcript. A refresh reads only new edit ranges. A new edit older than its file's newest one (a late subagent
 * write) resets that file's chain: its payloads are read again and replayed from the start.
 * Busy: the last step is Current and its files end at the disk. Idle: the live text is dropped and only blob ids
 * stay cached. Memory is bounded by the files of the busy prompts.
 */
async function lastPrompt(t: Transcript, subs: Transcript[], cp: Checkpoint, busy: boolean, blobs: Blobs): Promise<PromptRec> {}
```

## Rows

| Row | Kind | Id | Order | Origin |
|---|---|---|---|---|
| Prompt | `prompt` (new group kind) | `p:<wt>:<session>:<prompt>` | checkpoint time | of the prompt text |
| Step | `step` / `current` | `e:<wt>:<session>:<call>` | first edit time | claude |
| Unrecorded changes | `step` | `u:<wt>:<session>:<prompt>` | next checkpoint time | hand |

- `prune` compacts a prompt with one child, as it does for sessions. A session with one prompt that has one step collapses into `Session › Prompt › Step`.
- Current keeps its id when the session goes idle, so a closed or staged Current stays closed or staged.
- Edits before the first narration of a subagent form a step named after the subagent's task.
- Ids of the old prompt leaves (`p:`) now name groups. Stored closed and staged ids of prompts no longer match any leaf. The extension has not been released, so there is no migration.
- The pick engine, marks and finished-work proof stay unchanged: steps are plain leaves with one change per path, and a prompt's fold equals its old single change.

## Edits (one thematic diff each)

1. `records/transcript.ts`: narration ranges, `readRanges`, `call`, `offset` and `end` on edits, `readNarrations`; `records/locate.ts`: `agentDescription`.
2. `model/blobs.ts` (new): `owner`, caches and `blobStore`, moved out of timeline.ts.
3. `model/rebuild.ts`: `PromptRec`/`StepRec`, `tag`, chains and `feed`, `segment`, `build`, closed prompt cache, `lastPrompt`.
4. `model/timeline.ts`, `model/naming.ts`, `types.ts`, `view/tree.ts`, `extension.ts`: prompt groups, step rows, compacting, step names, the prompt icon by origin, passing `blobStore`.
5. Docs: the done properties of [Feature] Prompt steps, its behaviors and this design; `known-issues/records.md` (fixes "credited to the earlier prompt"), `known-issues/resources.md` (fixes the quadratic re-parse and the unbounded replayed content).
