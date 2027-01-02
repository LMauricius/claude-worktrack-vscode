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
    /** Common git dir: the repository this worktree belongs to. */
    repo: string;
    /** The workspace shows it: picks of its repository go into its index (design: One view of the workspace). */
    home: boolean;
}

/** Who or what started a piece of work (convention: Icons show the origin). */
export type Origin = "prompt" | "slash" | "shell" | "claude" | "hand";

/**
 * One file change between two states. An absent side means create / delete.
 * `disk` replaces `after` when the change ends at the working file: its blob is hashed only when a merge needs it,
 * so listing large untracked files never writes objects.
 */
export interface FileChange {
    /** Worktree (absolute path) that holds `path`. Its repository's objects hold the blob ids. */
    worktree: string;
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
    /**
     * The change of the same worktree and path that this one starts from: its after side is this change's before
     * side, byte for byte (design: Earlier work found through links). Set once per refresh; never to a change that
     * ends at the working file. Absent: the chain breaks here, or this is the file's first listed change.
     */
    from?: Link;
}

/** A leaf and one of its changes. Holds the row itself, so closed and hidden rows stay reachable. */
export interface Link { row: Row; change: FileChange }

/** Outcome of a pick, computed by the pick engine (convention: Marks predict the pick). Conflict paths are absolute. */
export type Outcome =
    | { kind: "clean" }
    | { kind: "conflicts"; files: string[] };

/**
 * Mark = color + text of a row (convention: Marks predict the pick). `color` is a theme color id. `struck`: the name is
 * struck through (Staged, Possibly merged, Closed).
 */
export interface Mark { text: string; color: string | undefined; closed?: boolean; struck?: boolean }

export type RowKind = "commit" | "session" | "prompt" | "step" | "current" | "local" | "file";

/** Node of the work tree. Groups hold children; leaves (commit, step, current, local) hold changes. */
export interface Row {
    id: RowId;
    kind: RowKind;
    name: string;
    tooltip: string;
    origin: Origin;
    /** The linked worktree (no home worktree) the row's work comes from; undefined for home work and groups. */
    worktree: string | undefined;
    /** Leaves: own changes in time order. Groups: empty (the engine folds the leaves). File rows: the one change. */
    changes: FileChange[];
    children: Row[];
    editing: boolean;
    /** Fold order of leaves in a group pick: commits, then steps by first edit, then local changes. */
    order: number;
    /** Text before the mark (the worktree and branch of linked work). */
    description?: string;
}
