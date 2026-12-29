import { todo } from "../util/todo";
import type { BlobId, CommitId, RepoPath, Worktree } from "../types";

/**
 * Thin wrapper over git plumbing. The only module that spawns git.
 * Rule: nothing here writes the working tree, creates commits, branches, stashes or refs.
 * The single write is `writeIndex` (atomic, via a temp index file + rename).
 */

/** Run git with argv (no shell); return stdout as Buffer. Non-zero exit throws a typed error, never shown raw. */
export async function git(cwd: string, args: string[], input?: Buffer): Promise<Buffer> {
    return todo("git");
}

/** `git worktree list --porcelain -z`. */
export async function listWorktrees(repo: string): Promise<Worktree[]> {
    return todo("listWorktrees");
}

/** Index entries for paths: `git ls-files -s -z`. Missing path → undefined (not staged / absent). */
export async function readIndex(worktree: string, paths: RepoPath[]): Promise<Map<RepoPath, { mode: string; blob: BlobId } | undefined>> {
    return todo("readIndex");
}

/** True when the index equals HEAD (`git diff --cached --quiet`). Used to drop every Staged mark. */
export async function indexIsEmpty(worktree: string): Promise<boolean> {
    return todo("indexIsEmpty");
}

/** Store content as blob (`git hash-object -w --stdin`). Applies no filters: content is already canonical. */
export async function writeBlob(repo: string, content: Buffer): Promise<BlobId> {
    return todo("writeBlob");
}

/** Read blob bytes (`git cat-file --batch`, one long-lived process per repo). */
export async function readBlob(repo: string, blob: BlobId): Promise<Buffer> {
    return todo("readBlob");
}

/** Blob id of a working file as git would stage it (`git hash-object --path=<p>`; clean filters, EOL). */
export async function hashWorkingFile(worktree: string, path: RepoPath): Promise<BlobId> {
    return todo("hashWorkingFile");
}

/** Commits on `head` missing from `main`, oldest first (`git rev-list --reverse --cherry-pick` optional). */
export async function unmergedCommits(repo: string, head: CommitId, main: string, hideCherryPicked: boolean): Promise<CommitId[]> {
    return todo("unmergedCommits");
}

/** 3-way content merge of one file (`git merge-file -p --stdin`-style via temp blobs). Never touches the worktree. */
export async function mergeBlobs(repo: string, base: BlobId | undefined, ours: BlobId | undefined, theirs: BlobId | undefined): Promise<{ blob: BlobId | undefined; conflicted: boolean }> {
    return todo("mergeBlobs");
}

/**
 * Write all index entries at once (`git update-index --index-info -z` on a copy of the index, then rename).
 * Conflicted files are written as stage 1/2/3 entries.
 */
export async function writeIndex(worktree: string, entries: IndexWrite[]): Promise<void> {
    return todo("writeIndex");
}

export type IndexWrite =
    | { path: RepoPath; mode: string; blob: BlobId }
    | { path: RepoPath; remove: true }
    | { path: RepoPath; conflict: { base?: BlobId; ours?: BlobId; theirs?: BlobId }; mode: string };
