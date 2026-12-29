/**
 * Shared data model. Pure data: no vscode imports, so the model and pick engine are testable outside VS Code.
 */

/** Immutable git object id. URIs and caches key on these, never on symbolic refs. */
export type BlobId = string;
export type CommitId = string;

/** Repository-relative path with forward slashes. */
export type RepoPath = string;

/** Stable row identity. Survives restarts (closed rows, Staged marks are keyed by it). */
export type RowId = string;

export interface Worktree {
    path: string;
    branch: string | undefined; // undefined: detached HEAD
    head: CommitId;
    isMain: boolean;
}

/** Who or what started a piece of work (convention: Icons show the origin). */
export type Origin = "prompt" | "slash" | "shell" | "claude" | "person" | "hand";

/** One file change between two states. Either side absent means create / delete. */
export interface FileChange {
    path: RepoPath;
    before: BlobId | undefined;
    after: BlobId | undefined;
}

/** Outcome of a pick, computed by the pick engine (convention: Marks predict the pick). */
export type Outcome =
    | { kind: "clean" }
    | { kind: "needsEarlier"; earlier: RowId[] }
    | { kind: "conflicts"; files: RepoPath[] };

/** Work state that overrides or alters the outcome color. */
export interface WorkState {
    editing: boolean;
    staged: boolean;
    possiblyMerged: boolean;
    gone: boolean;
    closed: boolean;
}

export type RowKind =
    | "worktree" | "commit" | "session" | "prompt" | "unit"
    | "step" | "current" | "local" | "outside" | "folder" | "file";

/** Node of the work tree. Groups hold children; leaves hold changes. */
export interface Row {
    id: RowId;
    kind: RowKind;
    name: string;
    tooltip: string;
    origin: Origin;
    /** Ordering key that a pick never changes (pitfalls: stable order). */
    order: number;
    worktree: string;
    changes: FileChange[];
    children: Row[];
    state: WorkState;
}
