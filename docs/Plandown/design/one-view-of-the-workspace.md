# [Design] One view of the workspace
    done: true

How the view shows every repository of the workspace as one timeline, so that a step which changed files in several repositories is one row. It replaces the single repository of the window, and the worktree rows, everywhere. It extends [Design] Prompt steps from hook snapshots; everything not named here stays as that design describes.

Today the view reads the repository of the first workspace folder only. Changes that a session makes in a second folder, in a nested clone or in a submodule are dropped, since no worktree owns them. A workspace folder that holds repositories without being one shows no work at all, although the git extension lists those repositories.

Implements:
- [Feature] Work view
- [Feature] Pick
- [Convention] All or nothing

## Terms

| Term | Meaning |
|---|---|
| Repository | One git repository, identified by its common git directory. It has one or more worktrees. |
| Home worktree | The worktree of a repository that the workspace shows. Picks of the repository's changes go into its index. Each repository of the view has exactly one. |
| Linked work | Work in a worktree that is no home worktree, such as a worktree that Claude created for a session or an agent. |
| Part | The changes of one step in one worktree. |
| Home part | The parts of one step in all home worktrees together. |

## Decisions

| Topic | Choice |
|---|---|
| Discovery | The repositories come from the built-in git extension (`vscode.git`, API version 1). A repository counts when its root lies inside a workspace folder or holds one. Repositories that the git extension opened for an editor outside the workspace are left out. Entries of kind `worktree` add nothing: every worktree of a repository comes from `git worktree list` anyway. Without the git extension (disabled, or not yet initialized within 5 seconds), the top of each workspace folder is used, as today. The view refreshes when the git extension opens or closes a repository. |
| Home worktree | The discovered root of a repository. When two discovered roots belong to one repository (two workspace folders on two of its worktrees), the one of the earlier workspace folder is home, and the other one is linked. |
| Layout | No worktree rows. The top level holds the unmerged commits of linked worktrees (oldest first, across all repositories), then the sessions (by their first prompt), then the Local changes rows. |
| Splitting a step | A step becomes one row for its home part and one row for each linked worktree it changed, in this order. They are consecutive, since each takes the step's time and the next fold positions. A row of linked work is named `<step> · <worktree>`. Why: parts of two worktrees of one repository pick into the same index and may touch the same paths; one row could not fold them. |
| Row ids | `e:<lane>:<session>:<step>`, where the lane is empty for the home part and the worktree path for linked work. The same holds for `u:`, `c:` and `l:` rows. Closed rows and Staged marks of home rows, which carried the worktree path, are lost once. |
| Rows of linked work | Their description names the worktree and its branch, before the mark. They carry the worktree, so **Show** applies to them. The busy count of a worktree is no longer shown. |
| Local changes | One row for all home worktrees. Each linked worktree with changes has its own row, `Local changes · <worktree>`, after it. |
| File rows | A file's description is its folder relative to the workspace folder that holds it (`asRelativePath`), so files of several repositories stay apart. |
| Changes | Every `FileChange` names its worktree. Its blob ids live in that worktree's repository. Diffs, hashes, merges and the content provider use it, never the row's. |
| Targets | One pick target per repository, the index of its home worktree. Every worktree of the repository maps to it. The engine folds the changes of each target separately, in fold order; a pick or a mark is clean when every target is clean. |
| Finished work | Proofs stay within a repository: its home branch, and the listed commits of its other worktrees. |
| Possibly merged | Per change, as today, against the target's index, the target's `HEAD` and the `HEAD` of the change's own worktree. |
| Staged marks | Kept per home worktree, as today. A pick stores, for each target it wrote, the key of the leaf's part in that target. A leaf is Staged when every target it touches still holds its key. An index that matches its `HEAD` clears the marks of its own target only. |
| Index write | All or nothing across repositories, in three phases. 1. Lock: create each target's `index.lock` exclusively, in path order. When one exists, remove the locks taken so far and refuse; nothing is written. 2. Build: copy each index, under its lock, and run `update-index --index-info` on the copy (`GIT_INDEX_FILE`). 3. Swap: rename each copy over its index, then remove its lock. A pick of one repository takes the same path, so there is one writer. |
| Sessions | A session counts when its recorded `cwd` lies in a worktree of the view or in a workspace folder. Transcript folders are nominated by the prefixes of both. |
| Snapshot hook | The hook snapshots every repository of the project: the one holding `CLAUDE_PROJECT_DIR` first, then every listed root that holds the project directory (with its links resolved) or lies inside it. A repository that the hook has already tried is skipped, so each store holds the trees of one worktree. Each repository keeps its own store and log, as today. The extension reads, per session, the store of the worktree that holds the session's `cwd`, and the store of every other repository's home worktree. |
| Repository lists | Each window writes its home worktrees to `repos/<window>.list` in the extension's global storage, next to the hook script, one root per line. The file is replaced by a rename when the layout changes and at least once a day, and it is deleted when the window closes. Lists not rewritten for 7 days belong to windows that crashed and are deleted. The hook reads every list file. A root that no longer exists fails its snapshot silently. |
| Coverage | Decided per log. A file of a covered repository gets its runs from that repository's intervals; the other files of the prompt keep the replay. |
| Retention | Each repository's stores are pruned as today. |
| Refresh | The refresh is split into `locate`, `collect` and `render` (known issue: The refresh does everything in one body). Watchers and the pruning of stores depend only on what `locate` returns. |

## Flow

### Refresh

```mermaid
flowchart TD
    D[discover: git extension repositories, else workspace folder tops] --> L[locate: repositories, worktrees, home of each]
    L --> W[watchers, repository list for the hook, pruning]
    L --> C[collect]
    C --> S[rebuild sessions: logs of every snapshotted repository]
    S --> T[timeline: split steps into home part and linked parts]
    T --> M[marks: simulate per target]
    M --> R[render: tree, decorations, content provider]
```

### Pick

```mermaid
sequenceDiagram
    participant P as pick
    participant E as engine
    participant G as git
    P->>E: simulateAll(targets, changes, prepare)
    E-->>P: one prepared part per target, or the conflicts
    P->>G: writeIndexes(parts)
    G->>G: take every index.lock, or refuse and release
    G->>G: update-index on a copy of each index
    G->>G: rename each copy over its index, release its lock
    P->>P: Staged keys per target, message box of each repository
```

### Hook

```mermaid
flowchart TD
    I[read session and call id] --> R[roots: the repository holding the project dir, plus listed roots inside or around it]
    R --> E{for each root}
    E --> K[lock the session's store of that repository]
    K --> N[snapshot, log line, unlock]
    N --> E
```

## Data model

### `src/types.ts`

```ts
export interface Worktree {
    path: string;
    branch: string | undefined;
    head: string;
    isMain: boolean;
    /** Common git dir: the repository this worktree belongs to. */
    repo: string;
    /** The workspace shows it: picks of its repository go into its index. */
    home: boolean;
}

export interface FileChange {
    // ...unchanged fields
    /** Worktree that holds `path`. Its repository's objects hold the blob ids. */
    worktree: string;
}

export interface Row {
    // ...unchanged fields, except:
    /** The linked worktree the row's work comes from; undefined for home work and groups. Show applies when set. */
    worktree: string | undefined;
}
```

`RowKind` loses `worktree`.

### `src/workspace/discover.ts` (new, the only module here that imports vscode)

```ts
/**
 * Roots of the repositories the view shows, in workspace folder order. From the git extension when it is active and
 * initialized, else the top of each workspace folder. Kind `worktree` entries and roots outside the workspace are
 * left out (see Decisions).
 */
export async function discover(): Promise<{ roots: string[]; folders: string[] }> {}

/** Call `fire` whenever the git extension opens or closes a repository, or the workspace folders change. */
export function onDiscoveryChange(fire: () => void): vscode.Disposable {}
```

### `src/workspace/locate.ts` (new, free of vscode)

```ts
export interface Layout {
    /** Every worktree of every repository; home worktrees first, in root order. Unborn and missing ones left out. */
    worktrees: Worktree[];
    /** Repository (common dir) → its home worktree. */
    homes: Map<string, Worktree>;
    folders: string[];
    /** Changes when the worktree list or the homes change: watchers and pruning follow it. */
    key: string;
}

/** Resolve each root to its repository, list the repositories' worktrees, pick the homes. */
export async function locate(roots: string[], folders: string[]): Promise<Layout> {}
```

### `src/workspace/collect.ts` (new, free of vscode)

```ts
/** Everything the view shows, from a layout and the settings. The former body of `rebuild`, without the view. */
export async function collect(layout: Layout, settings: Settings, store: Store): Promise<{ rows: Row[]; marks: Map<RowId, Mark> }> {}
```

`Mark` moves from `view/marks.ts` to `types.ts`, and `computeMarks` to `pick/marks.ts`, so that `collect` needs no vscode types. `view/marks.ts` keeps the decorations.

### `src/pick/engine.ts`

```ts
/** Pick target of every worktree: all worktrees of a repository map to its home worktree's Target. */
export type Targets = Map<string, Target>;

export async function targets(layout: Layout): Promise<Targets> {}

/** Outcome over all targets; conflict paths are absolute. `parts`: the prepared write of each target that changes. */
export interface Plan { outcome: Outcome; empty: boolean; parts: { t: Target; prepared: Prepared }[] }

/** Split `changes` by target (order kept), simulate each, combine. */
export async function simulateAll(ts: Targets, changes: FileChange[], prepare: boolean): Promise<Plan> {}

/** Write every part, all or none (g.writeIndexes). */
export function commit(plan: Plan): Promise<void> {}

/** Changes split by target, in input order within each. */
export function byTarget(ts: Targets, changes: FileChange[]): Map<Target, FileChange[]> {}

/** Leaves of a pick; commits of a home worktree are skipped, since its branch has them. */
export function leaves(row: Row, isClosed: (id: string) => boolean): Row[] {}
```

`simulate` and `changeKey` stay per target. `changeKey` is called with the leaf's changes of one target.

### `src/git/git.ts`

```ts
/** Index file of a worktree (`rev-parse --git-path index`), absolute. */
export async function indexPath(cwd: string): Promise<string> {}

/**
 * Write several indexes, all or none, by the three phases in Decisions. Throws IndexBusy, before anything is written,
 * when an index.lock exists. Replaces writeIndex.
 */
export async function writeIndexes(parts: { cwd: string; entries: IndexWrite[]; zero: string }[]): Promise<void> {}

/** An index.lock of one of the targets exists: another git process works on it. */
export class IndexBusy extends GitError { readonly worktree: string }
```

### `src/model/blobs.ts`

`blobStore(worktrees, eol)` loses `common`: each worktree names its repository. `snapshotted` returns every store of the session:

```ts
/** The stores a session may have: at most one per repository (see Snapshot hook), with the paths each snapshots. */
snapshotted(cwd: string | undefined, session: string): { worktree: string; store: string; holds(abs: string): boolean }[];
```

### `src/model/rebuild.ts`

`sessionLog` reads each store's log. A prompt's coverage, span and closing are computed per log by the existing `readLog` and `promptSpan`. `closedPrompt` and `lastPrompt` take the list of covers; each file uses the cover whose `holds` accepts it, or the replay when there is none. The anchors of a covered prompt are kept per log.

### `src/model/timeline.ts`

`Inputs` gets the `Layout` instead of `worktrees` and `window`. `changesOf` is unchanged. `sessionRows` builds the whole timeline once; for each step it groups the kept changes by lane (home, or the linked worktree) and emits one row per lane. `localRow` runs per lane. `buildTimeline` returns commits, sessions and Local changes rows at the top level.

### `src/view/tree.ts`, `src/view/commands.ts`, `src/view/content.ts`

File rows take their URI from `change.worktree`. `showable` is set on rows with a `worktree`. Pick refuses by `IndexBusy` with the worktree's name, and adds the row's name to the message box of every repository it wrote.

### `hooks/snapshot.sh`

```sh
# 2. Roots: CLAUDE_PROJECT_DIR (links resolved) first; then every line of $(dirname "$0")/repos/*.list that lies
#    inside the project dir or holds it. A repository already tried is skipped by its common dir.
# 3-5. For each root, in order: lock its store, snapshot, log, unlock. A root that fails is skipped; the others go on.
#    No subshell per root: the lock's pid must be the hook's own.
```

### `src/hooks/repos.ts` (new)

```ts
/** Write this window's roots to `<storage>/repos/<window>.list` (temporary file, then rename). */
export async function publishRoots(storage: string, window: string, roots: string[]): Promise<void> {}

/** Delete this window's list. Called when the window closes, so it is synchronous. */
export function withdrawRoots(storage: string, window: string): void {}

/** Delete the lists that no window rewrote for 7 days. */
export async function pruneLists(storage: string): Promise<number> {}
```

## Limits

- The swap phase renames one index after the other. A failure between two renames (a crash, or a Windows process that holds an index open) leaves a partial pick. A crash between the lock and the swap leaves `index.lock` files, which make git refuse until they are removed.
- A hook call takes one snapshot per repository. With many repositories, a call may reach the hook's timeout of 10 seconds; the repositories after that point then have no line for it, and their prompt keeps the replay.
- A repository list of a window that crashed stays for up to 7 days. Its roots still have to hold or lie inside the project directory.
- Paths in the lists are compared as strings, so a root written with another case or separator (Windows) is not found.
- The activation events cover repositories one folder level below a workspace folder. A workspace whose repositories lie deeper shows the view once it is opened.
- Sessions started before the hook reads a list snapshot only the repository of their project directory until the list exists.

## Edits (one thematic diff each)

1. Specification: [Behavior] Worktrees and agents becomes [Behavior] Several repositories and [Behavior] Linked work; [Behavior] Grouping loses the worktree level; [Behavior] Showing a worktree applies to rows of linked work; [Behavior] Picking across repositories under [Feature] Pick; [Behavior] Snapshot hooks names the repository lists. The overview's diagram and terms follow.
2. The refresh split into `locate`, `collect` and `render`, still for one repository (no behavior change).
3. Discovery, `Layout` with homes, and the session filter by workspace folders.
4. `FileChange.worktree`, the lanes in `timeline.ts`, the tree and the content provider.
5. `Targets`, `simulateAll`, `writeIndexes`, the Staged marks per target and the pick command.
6. The repository lists, the hook's roots, and the logs per repository in `rebuild.ts` and `blobs.ts`.
7. Known issues, and the done properties.
