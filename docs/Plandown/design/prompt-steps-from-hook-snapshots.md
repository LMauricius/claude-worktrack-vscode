# [Design] Prompt steps from hook snapshots
    done: true

How exact file states are recorded around every tool call that can change files, and how they replace the replay of recorded edits. It extends [Design] Prompt steps from recorded edits and [Design] Shell edits in steps. Everything not named here stays as those designs describe.

The records that Claude Code writes are incomplete. A shell command may change files without a `bashEditDiff`, most files that only shell commands touch have no backup, and a deletion's hunks do not tell whether the file ended with a newline. Hooks that snapshot the worktree before and after each call close all three gaps: every change is known as two blobs, so nothing needs to be undone or derived.

Implements:
- [Behavior] Shell edits with snapshot hooks
- [Behavior] Unrecorded changes in covered prompts
- [Behavior] Snapshot hooks

## Records

A snapshot is the tree of a worktree's tracked and untracked files at one moment, taken by `git add -A` into a private index and `git write-tree`. Ignored files are not part of it, which matches the view.

Each session keeps its own store in the repository's common git directory, so that all worktrees share it:

| Path | Content |
|---|---|
| `<common>/worktrack/<session>/objects/` | Object database of the snapshots. Its alternate is `<common>/objects`, so only new blobs and trees are written. |
| `<common>/worktrack/<session>/index` | The private index. It is only a stat cache; its content never matters. |
| `<common>/worktrack/<session>/log` | One line per snapshot: `pre <call> <tree>` or `post <call> <tree>`, in snapshot order. |
| `<common>/worktrack/<session>/lock/` | A directory that exists while a hook takes a snapshot. Its file `pid` names the hook's process. |

Git ignores unknown directories inside the git directory. The store creates no refs, so it changes nothing that git commands show. Garbage collection never touches it, since it is not the repository's object database.

## Decisions

| Topic | Choice |
|---|---|
| Installation | A command of the extension (**Install Snapshot Hooks**) writes the hooks into Claude Code's user settings (`settings.json` in `CLAUDE_CONFIG_DIR`, or `~/.claude`), after a dialog that says what the hooks do and store. A second command (**Remove Snapshot Hooks**) removes them. Each hook entry has a timeout of 10 seconds. This is the one exception to [Convention] Read-only records, and the convention states it. |
| Hooked events | `PreToolUse` and `PostToolUse`, plus `PostToolUseFailure` where Claude Code offers it. Prompt and stop events add nothing: every change between two calls is foreign work, wherever it falls between them. |
| Hooked tools | The matcher `^(Bash\|Edit\|Write\|MultiEdit\|NotebookEdit\|mcp__.*)$`. Read-only tools are left out, since they are the most frequent calls. `Agent` and `Task` are left out too: a call spanning a whole subagent would overlap every call of that subagent. A tool outside the list that changes files leaves its change in a foreign interval, where it is listed as Unrecorded changes. |
| Hook script | A POSIX `sh` script that needs only `git` and the POSIX utilities `sed`, `mkdir`, `cp`, `rm` and `sleep`, which the shell of Git for Windows has too. The extension ships it and copies it to its global storage on activation, so the path in the settings survives updates. |
| Snapshotted worktree | The worktree that contains `CLAUDE_PROJECT_DIR`. It stays fixed for the whole session, while the Bash tool's working directory may move. Files outside it keep the replay. The extension finds it as the worktree that holds the session's recorded `cwd`, which is where the session started. A project directory inside a nested repository that is no worktree writes its store into that repository, where the extension never looks: its prompts keep the replay. |
| First snapshot of a session | Its private index starts as a copy of the worktree's own index. `git add -A` then only checks file stats instead of hashing every file. When the copy fails, the index starts empty. |
| Concurrency | The `lock/` directory serializes the hooks of one session (parallel calls, subagents). A snapshot and its log line are written under the lock, so the log order is the snapshot order. A hook that waits longer than 2 seconds gives up and writes nothing. The holder writes its process id into `lock/pid`. A waiter removes the lock when that process no longer exists (`kill -0` fails), so a hook killed by its timeout frees the lock at once. A lock without `pid` belongs to a hook that is just taking it. |
| Failure | The script always exits 0 and prints nothing, so it never blocks or alters a call. Git's output goes to `/dev/null`. Since the hook holds the session lock, an `index.lock` left by a killed hook is stale and is removed first. |
| Input | `session_id` and `tool_use_id` are taken from the hook's JSON input with `sed`. Quotes inside JSON strings are escaped, so the patterns only match the structure. Both values are checked against strict patterns before they become part of a path. |
| Interval | The span between two consecutive snapshots of a session. Its owner is the set of calls open during it. A call is open from its `pre` line to its `post` line. A call without a `post` line (denied, blocked or interrupted) is open only during the interval right after its `pre` line. |
| Owner | No open call: foreign work (by hand, a background command, another session). One open call: that call. Several calls of one step: that step. Several calls of different steps: an Unrecorded changes row whose note names those steps. |
| Coverage | A prompt is built from snapshots when every hooked call of the prompt (main and subagent transcripts) has a `pre` line, and every call without a `post` line left its interval unchanged. Otherwise the prompt keeps the replay of recorded edits. Main calls belong to a prompt by their offset, subagent calls by their time, like recorded edits. In the live prompt of a busy session, a call without a `post` line may still be running, so it stays open to the end of the log; a call without any log line yet is skipped, since its hook may still be writing. |
| Span of a prompt | The log lines of the prompt's own calls, from the first to the last. Intervals inside the span belong to the prompt. |
| Precedence | In a covered prompt, snapshots replace every recorded payload: `bashEditDiff`, Edit hunks and Write contents. The payloads are not used. |
| Foreign intervals | Inside a covered prompt, they form Unrecorded changes rows. A foreign interval comes after the step that owns the last changing interval before it. All foreign intervals after the same step form one row, placed right after that step; those before the first changing interval are placed at the prompt's start. |
| Closing | The intervals from the prompt's last log line to the first log line of the next prompt form the row that closes the prompt, as before. They count only when that next line belongs to the next prompt; otherwise the next prompt has no snapshot, and the prompt is closed against the next checkpoint as in the replay. This keeps the work of an uncovered prompt out of the row that closes the covered one before it. |
| Step times | A step's time is the time of its first call. Fold order must follow the log, so each row's time is raised to the time of the row before it where it would be earlier. A foreign row takes the time of the call that owns the last changing interval before it. |
| Single candidate | It still applies to the foreign rows of a covered prompt. The candidates are the background Bash calls; unavailable diffs no longer occur. The candidate's step takes the foreign intervals after its first background call in every file that no later step changes. |
| Blobs | Snapshot blobs are copied into `<common>/objects` before the model uses their ids. A staged blob must never live only in the store, since the store may be deleted later. The copy reads with the store as an alternate and writes without it; otherwise git would find the object in the alternate and skip the write. One `pack-objects --stdout` with the store as alternate, piped into one `unpack-objects` without it, copies any number of blobs and skips those the repository already has. |
| Anchors | A covered prompt hands its first snapshot tree to the prompts before it. A file that no later prompt knows otherwise is anchored at its entry in that tree (absent when the tree lacks it), instead of the disk. So prompts recorded before the hooks were installed still derive their starts from an exact state. |
| Injection | Git access of snapshots (reading trees and blobs, diffs, the blob copy) goes through `Blobs`, so that `rebuild.ts` stays free of git. |
| Retention | The extension deletes a session's store once the session's transcript no longer exists, which is how Claude Code ends old sessions. It checks when a window starts and then at most once a day, against the transcripts of every project folder, since a session's folder may belong to a removed worktree. A store stays while its lock exists or while it is younger than an hour. Nothing is deleted when the project folders cannot be listed or hold no transcript at all. Removing the hooks keeps the stores. |

## Flow

### Hook

```mermaid
sequenceDiagram
    participant C as Claude Code
    participant H as snapshot.sh
    participant G as git
    C->>H: PreToolUse (JSON on stdin)
    H->>H: read session_id, tool_use_id; check them
    H->>H: take lock/
    H->>G: add -A, write-tree (private index, store objects)
    G-->>H: tree id
    H->>H: append "pre call tree" to log; release lock/
    H-->>C: exit 0, no output
    C->>C: run the tool
    C->>H: PostToolUse
    H->>G: same snapshot
    H->>H: append "post call tree"
```

### Extension

```mermaid
flowchart TD
    S[scanTranscript: also the ids of hooked calls] --> L[readSnapshots: log lines since the last read]
    L --> I[intervals: owner of each span between snapshots]
    I --> V{prompt covered?}
    V -->|no| R[replay of recorded edits, unchanged]
    V -->|yes| D[diff-tree --stdin: changed files per interval]
    D --> B[copy the used blobs into the repository]
    B --> G[runs per owner, as blob ids]
    G --> M[segmentation, unchanged]
    R --> M
    M --> P[PromptRec]
```

## Data model

### `hooks/snapshot.sh` (new)

```sh
#!/bin/sh
# Snapshot the session's worktree before or after a tool call. $1: pre or post.
# Never fails and never prints: a hook's exit code and output could change the call.

# 1. Input: session_id and tool_use_id from the JSON on stdin; leave unless both match their patterns.
# 2. Worktree: the top of CLAUDE_PROJECT_DIR and its common git directory; leave outside a repository.
#    Clear GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE and GIT_OBJECT_DIRECTORY inherited from Claude Code.
# 3. Lock: mkdir lock/ and write lock/pid, retrying for up to 2 seconds; remove a lock whose pid is gone.
# 4. Snapshot: remove a stale index.lock; seed the index on first use; add -A and write-tree with
#    GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY and GIT_ALTERNATE_OBJECT_DIRECTORIES set to the store.
# 5. Log: append "$1 <call> <tree>" only when the snapshot succeeded; release the lock.
```

### `hooks/install.ts` (new)

```ts
/** Whether the user settings hold our hooks, and whether they point at the current script. */
export async function hookState(): Promise<"absent" | "installed" | "outdated"> {}

/**
 * Add our hook entries to the user settings, keeping every other key and hook. They are recognized by the script path.
 * Refuses when the settings do not parse. Writes a temporary file and renames it; when the settings changed since
 * they were read, it reads them again and retries once.
 */
export async function installHooks(script: string): Promise<void> {}

/** Remove our hook entries, the same way. */
export async function removeHooks(): Promise<void> {}
```

### `records/snapshots.ts` (new)

```ts
/** One log line. */
export interface Snapshot { at: "pre" | "post"; call: string; tree: string }

/** The store of a session; undefined for an id that is no session id. */
export function storeDir(common: string, session: string): string | undefined {}

/**
 * Log lines of a store from byte `from` on, and where the next read starts. A last line without its newline is left
 * for later, since a hook may still be writing it. Lines that do not match the format are skipped. A log shorter than
 * `from` was replaced: it is read again from the start, and `reset` says so.
 */
export async function readSnapshots(store: string, from: number): Promise<{ snaps: Snapshot[]; next: number; reset: boolean }> {}
```

### `records/transcript.ts`

```ts
export interface Transcript {
    // ...unchanged fields
    /** tool_use ids of calls that the hook matcher covers, with their byte offsets and times, in transcript order. */
    hooked: { call: string; offset: number; time: string }[];
}

export interface UnknownAction {
    // ...unchanged fields
    /** The call ran in the background (rather than recording no diff): a candidate in covered prompts too. */
    background: boolean;
}
```

The scan gains one branch: a tool_use block whose name matches the hook matcher keeps its id, offset and time. Id, name and time are found by byte search, since the line also holds the call's input, which is as long as the file a Write creates. The offset gives a call's step key through the existing tagging; the time places subagent calls in their prompt and orders the steps.

### `model/snapshots.ts` (new)

```ts
/** A span between two consecutive snapshots. calls: the calls open during it; unknown: a call without post changed something. */
export interface Interval { before: string; after: string; calls: string[]; unknown: boolean }

/** The intervals of a session's log and the log lines of each call. */
export interface Log { snaps: Snapshot[]; spans: Interval[]; lines: Map<string, { pre: number | undefined; last: number }> }

/** Analyze a log by the rules in Decisions. `running`: calls of a busy live prompt, which may still be running. Pure. */
export function readLog(snaps: Snapshot[], running: Set<string>): Log {}

/**
 * The span of a prompt's calls and whether the interval after it closes the prompt; undefined when the prompt is not
 * covered. `live`: calls without any log line yet are pending. Pure.
 */
export function promptSpan(log: Log, calls: Set<string>, next: Set<string> | undefined, live: boolean): { first: number; last: number; closing: boolean } | undefined {}
```

### `model/blobs.ts`

`Blobs` gains three members, so that `rebuild.ts` stays free of git:

```ts
/** The worktree a session snapshots (the deepest one holding its cwd), its store, and whether that worktree stages a path. */
snapshotted(cwd: string | undefined, session: string): { worktree: string; store: string; holds(abs: string): boolean } | undefined;

/** Changed files of each tree pair, by one `git diff-tree -r -z --stdin`, with their blobs copied into the repository. */
treeChanges(worktree: string, store: string, pairs: [string, string][]): Promise<{ abs: string; from: BlobId | null; to: BlobId | null }[][]>;

/** A file's state in a snapshot tree, as an anchor for the prompts before. */
treeAnchor(worktree: string, store: string, tree: string, abs: string): Promise<{ blob: BlobId | null; text: string | null } | undefined>;
```

### `hooks/retention.ts` (new)

```ts
/** Delete the stores whose session has no transcript in `projects` any more, by the rules in Decisions. Returns their session ids. */
export async function pruneStores(common: string, projects: string): Promise<string[]> {}
```

### `model/rebuild.ts`

`closedPrompt` and `lastPrompt` check the prompt's coverage first. A covered prompt skips the replay, the anchors and the derived starts for every file inside the snapshotted worktree. Each changed file gets runs straight from its intervals: an interval owned by a call belongs to that call's step, a foreign one to the Unrecorded changes row after the step before it. The runs enter the existing segmentation, so a step that owns runs on both sides of another owner is handled like two steps that edit one file in turn.

The log is read incrementally, like the transcript, and a change of the log refreshes the view. In a busy session, the Current step ends at the disk as before; a file that only a running call has changed appears once the call's `post` snapshot is taken. An Unrecorded changes row is never the Current step.

## Limits

- Snapshots record what changed, not who changed it. An edit by hand or by another session while a call is open is credited to that call. This is the same gap as interleaved sessions today.
- A command that writes large files outside `.gitignore` makes every later snapshot hash them, and the store keeps each version. The hook's timeout bounds the time; nothing bounds the size until the store is deleted.
- Claude Code may apply hooks that were changed outside it only after a restart or a review in its `/hooks` menu. Sessions that were running at installation keep the replay until then.
- Sessions recorded before the installation keep the replay.
- On Windows, the hook needs the `sh` of Git for Windows.
- The hook takes the first `session_id` and the last `tool_use_id` of its input. Claude Code 2.1.345 writes `session_id` first, then `tool_input` (and `tool_response` after a call), then `tool_use_id`, so a key of the same name inside them is never read. Should a later version change that order, a wrong call id only leaves its prompt uncovered.
- A subagent's calls carry the parent session's `session_id`, plus `agent_id` and `agent_type`, so they share the parent's store (verified with Claude Code 2.1.345). A call that is denied gets a `pre` line and no `post` line.
- A stale lock whose process id was taken by a new, long-running process is never broken. The session's hooks then give up, and its prompts keep the replay.
- A common directory whose path holds a `:` splits the alternate on Unix. Snapshots then fail, and the prompts keep the replay.
- Stores are checked against the Claude Code folder that the extension reads (`CLAUDE_CONFIG_DIR`, or `~/.claude`). A session recorded under another folder loses its store after an hour; its prompts then keep the replay.

## Edits (one thematic diff each)

1. Specification: [Convention] Read-only records gains the hook exception; [Behavior] Shell edits and [Behavior] Unrecorded changes describe covered prompts; a new behavior describes the two commands, their dialog and what the store keeps.
2. `hooks/snapshot.sh`.
3. `hooks/install.ts`, the two commands in `package.json` and `extension.ts`, and the copy of the script on activation.
4. `records/snapshots.ts` and the `hooked` calls in `records/transcript.ts`.
5. `model/snapshots.ts`, the coverage check and the runs from intervals in `model/rebuild.ts`, and the blob copy in `model/blobs.ts`.
6. Retention of the stores, and the done properties of this design and the behaviors.
