/**
 * Shared data model. Pure data: no vscode imports, so the model and pick engine are testable outside VS Code.
 */

/** Immutable git object id. URIs and caches key on these, never on symbolic refs. */
export type BlobId = string;

/** Repository-relative path with forward slashes. */
export type RepoPath = string;

/** Stable row identity. Survives restarts (closed rows, Staged marks are keyed by it). */
export type RowId = string;

export interface Worktree {
    path: string;
    branch: string | undefined; // undefined: detached HEAD
    head: string;
    isMain: boolean;
}

/** Who or what started a piece of work (convention: Icons show the origin). */
export type Origin = "prompt" | "slash" | "shell" | "claude" | "hand";

/**
 * One file change between two states. An absent side means create / delete.
 * `disk` replaces `after` when the change ends at the working file: its blob is hashed only when a merge needs it,
 * so listing large untracked files never writes objects.
 */
export interface FileChange {
    path: RepoPath;
    before: BlobId | undefined;
    after: BlobId | undefined;
    /** Absolute path of the working file that is the after side. */
    disk?: string;
    /** Mode after the change (of a deleted file: its last mode). */
    mode: string;
    /**
     * Mode before the change, when it is known. A change whose two modes differ changes the mode (three-way, like
     * the content); without it, an existing index entry keeps its mode and a new one gets `mode`.
     */
    beforeMode?: string;
}

/** Outcome of a pick, computed by the pick engine (convention: Marks predict the pick). */
export type Outcome =
    | { kind: "clean" }
    | { kind: "conflicts"; files: RepoPath[] };

export type RowKind = "worktree" | "commit" | "session" | "prompt" | "step" | "current" | "local" | "file";

/** Node of the work tree. Groups hold children; leaves (commit, step, current, local) hold changes. */
export interface Row {
    id: RowId;
    kind: RowKind;
    name: string;
    tooltip: string;
    origin: Origin;
    /** Worktree the row's changes come from (absolute path). */
    worktree: string;
    /** Leaves: own changes in time order. Groups: empty (the engine folds the leaves). File rows: the one change. */
    changes: FileChange[];
    children: Row[];
    editing: boolean;
    /** Fold order of leaves in a group pick: commits, then steps by first edit, then local changes. */
    order: number;
    /** Text before the mark (a worktree's branch). */
    description?: string;
}
