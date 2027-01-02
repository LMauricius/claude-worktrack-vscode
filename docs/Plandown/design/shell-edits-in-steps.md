# [Design] Shell edits in steps
    done: true

How shell commands and their recorded diffs become part of a prompt's steps, as [Behavior] Shell edits and [Behavior] Unrecorded changes specify. It extends [Design] Prompt steps from recorded edits; everything not named here stays as that design describes.

Implements:
- [Behavior] Shell edits
- [Behavior] Unrecorded changes

## Records

A Bash result may carry a `bashEditDiff` object. Its fields, as found in real transcripts (Claude Code 2.1.311 to 2.1.345):

| Field | Meaning |
|---|---|
| `files` | Changed files with their hunks (`oldStart`, `oldLines`, `newStart`, `newLines`, `lines`). |
| `changedFiles` | Every changed file. It also holds the files that have no hunks. |
| `moreFiles` | How many changed files have no hunks (binary or too large). |
| `createdFiles`, `deletedFiles` | Files that did not exist before, or no longer exist after the command. |
| `unavailable` | The diff could not be computed. No file is listed. |

A Bash result without `bashEditDiff` changed nothing that Claude Code saw. A background command (`backgroundTaskId`) changes files after its result is written, so its changes are never recorded.

Two gaps decide the design:

- Claude Code keeps no checkpoint backup of most files that only shell commands touch (781 of 887 changed files in the transcripts tried). Without a start state, the replay drops such a file, and its change ends up under Local changes.
- A deletion's hunk removes every line, so a forward replay yields an empty file instead of an absent one.

## Decisions

| Topic | Choice |
|---|---|
| Created and deleted files | `created` also comes from `createdFiles`. A new `deleted` flag makes the state after the edit absent. |
| Changed files without hunks | An edit without payload. It already breaks the chain, so the step that ran the command absorbs the file's change from there on. |
| Start of a file without a backup | Derived by undoing the prompt's recorded edits of the file, newest first, from its anchor. |
| Anchor | The file's state at the start of the next prompt: a backup listed by that checkpoint, or the start derived for that prompt. For the last prompt, and for files no later prompt touches, it is the file on disk. When that file was modified after the prompt ended, the edits are undone from `HEAD`'s version first, and from the disk only when they do not undo from `HEAD`. Edits by hand therefore never end up in the states of committed work. |
| Undo stops | At a hunk that does not undo, a Write that did not create the file, a deletion (the final newline of the removed text is unknown) or an edit without payload. The file is then left out of the prompt's steps, and the anchors of earlier prompts are unknown too. The change becomes a gap: an Unrecorded changes row at the prompt's start, whose before side the timeline takes from the row above it, or from `HEAD` (see Gap bases). A working file modified after the prompt ended is a stale anchor and gives no gap, since it may hold later work. |
| Shell edits without a diff | They stay in the start undone from the anchor. Unless the anchor is stale, the prompt opens with a gap up to that start, so the start's content is staged before the first step. |
| Gap bases | The kept row above the gap. Without one, `HEAD`, when `HEAD`'s state of the file was committed before the row after the gap (the gap's end was read before it, so it may hold that commit). Otherwise the newest earlier finished row's end, and the gap is dropped without one. A merge from an older base conflicts where the commit lies next to the gap's lines, but it never takes a commit out again. |
| Backups made during a prompt | A backup's time is its mtime. Edits made before it are undone from the backup, and the later ones replay forward from it. When the undo fails, the change up to the backup is a gap, and the forward part stays exact. |
| Order of the session pass | Newest prompt first, so each prompt's derived starts become the anchors of the prompt before it. Only one text per file is held during the pass. |
| Candidate actions | Bash results with `unavailable` and background Bash results. Each is tagged with its step key, like an edit. |
| Single candidate | A closed prompt whose candidates all share one step key credits its residue to that step, with a note. A residue file that a step later in fold order owns stays under Unrecorded changes. |

## Flow

```mermaid
flowchart TD
    S[scanTranscript: edits, narrations, candidate actions] --> L[rebuildSession: prompts newest first]
    L --> A[anchors: disk, then each prompt's starts]
    A --> D[derive: undo the prompt's hunks of files without a backup]
    D --> F[feed and segment, unchanged]
    F --> C[candidate: one step takes the residue]
    C --> R[PromptRec]
    D -->|starts of this prompt| A
```

## Data model

### `records/transcript.ts`

```ts
export interface Transcript {
    // ...unchanged fields
    /** Byte ranges [start, end) of results whose file changes went unrecorded (unavailable diff, background Bash). */
    unknowns: number[];
}

export interface Hunk { oldStart: number; newStart: number; lines: string[] }

export interface RecordedEdit {
    // ...unchanged fields
    /** The file no longer exists after this edit. */
    deleted?: boolean;
}

/**
 * A result whose changes went unrecorded: when it happened and where it sits, so that it gets a step key.
 * Why: the single candidate rule needs the step during which the command ran, not its payload.
 */
export interface UnknownAction { call: string; time: string; offset: number }

/** Parse the candidate results in the given ranges. Lines without a call id yield nothing. */
export async function readUnknowns(file: string, ranges: number[]): Promise<UnknownAction[]> {}
```

The scan gains one branch inside the result branch: a result line holding `"backgroundTaskId":"`, or `"bashEditDiff":{` together with `"unavailable":true`, is kept in `unknowns`. As with the other patterns, quotes inside JSON strings are escaped, so these only match the structure.

`readEdits` reads the whole `bashEditDiff`:

1. each entry of `files` gives an edit with its hunks, flagged `created` or `deleted` when `createdFiles` or `deletedFiles` lists it;
2. each path of `changedFiles` without an entry in `files` gives an edit without payload, flagged the same way. A deletion needs no payload: its state is known.

### `model/rebuild.ts`

```ts
/** A file's state at a prompt boundary, as text. null text: the file is absent. */
interface Anchor { blob: BlobId | null; text: string | null }

/** A chain's start: a recorded backup, or a state derived by undoing edits. */
type Start = Tracked | { derived: Anchor; time: string };

/**
 * Undo hunks: the hunks with "+" and "-" swapped, placed at `newStart`. Strict, like applyHunks.
 * Why: the start of a file without a backup is only known from a later state.
 */
export function revertHunks(text: string, hunks: Hunk[]): string | undefined {}

/**
 * The state before `edits` (one file, time order), undone from `anchor`, newest first. undefined when an edit cannot
 * be undone (see Decisions). Reads the payloads of these edits once.
 */
async function derive(main: Transcript, abs: string, edits: Tagged[], anchor: Anchor, blobs: Blobs): Promise<Anchor | undefined> {}

/**
 * Anchors of the files without a backup, for one session pass. A prompt reads the anchor of a file (the disk when
 * none is set yet) and then sets its own start states, so that the prompt before it can derive from them.
 */
interface Anchors {
    get(abs: string): Promise<Anchor | undefined>;
    set(abs: string, state: Anchor): void;
}
```

`closedPrompt` and `lastPrompt` take the session's `Anchors`. A file that has edits in the prompt but no start from the checkpoint, `withUnlisted` or `latestBackups` gets a derived start. Its end side is its anchor. Both prompts then set the anchors of every file they know at their start: the backups they listed and the starts they derived.

The live replay derives a file's start once, when the file first appears, and then feeds its later edits forward. When a chain must replay from its start again (a late subagent write, or a text dropped while idle), a derived chain is derived again from the disk. A busy prompt's disk may already hold a change whose result is not written yet. The undo then either fails, and the file is left out until the prompt is closed and derived again, or it yields a start that the next recorded edit does not fit. That breaks the chain, and the step ends at the disk with a note.

`rebuildSession` walks the checkpoints newest first. A cached closed prompt keeps the part of its boundary that its checkpoint does not list; its derived starts are kept as unknown, since their texts are not stored. An uncached prompt below a cached one, which only happens after an eviction, therefore leaves its derived files out.

`build` gets the prompt's unknown actions, tagged with step keys. When they all share one key and the prompt has a residue, that step takes the residue file by file. Its change becomes [its own start, the end] when it is the file's last owner, or [the final state, the end] when it does not own the file. The step is created when it has no edits of its own (its id is the action's call id, its time the action's time). Its note reads: "Holds changes that no record explains; this step ran the only command whose changes were not recorded."

## Edits (one thematic diff each)

1. `records/transcript.ts`: `unknowns`, `readUnknowns`, `deleted`, `newStart`, and the full `bashEditDiff` in `readEdits`.
2. `model/rebuild.ts`: `revertHunks`, `Anchor`, `Start`, `derive`, `Anchors`, the newest-first session pass, the `deleted` state in `apply`, and the single candidate rule in `build`.
3. Docs: the done properties of [Behavior] Shell edits, [Behavior] Unrecorded changes and this design; `known-issues/records.md`.
