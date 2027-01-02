# Known issues: several repositories

Each entry states what goes wrong, why, and what is planned. **Accepted** marks a limit with no planned fix, together with the reason. The design is [Design] One view of the workspace (`docs/Plandown/design/one-view-of-the-workspace.md`).

## Hook lists compare paths as strings

- **Scope:** sessions whose project directory holds or lies inside other repositories of the view.
- **Symptom:** on Windows, the hook snapshots only the repository of the project directory, and the other repositories' prompts keep the replay. The hook's shell sees `/c/...`, while the list holds `C:\...`. A root whose own path runs through a symbolic link fails the same way.
- **Cause:** `hooks/snapshot.sh` matches each listed root against the project directory (with its links resolved) by `case` patterns.
- **Fix:** write each root to the list in both forms on Windows (the native path and the one of Git for Windows' shell), and resolve each root's links before writing it.

## The main branch setting applies to every repository

- **Scope:** workspaces with several repositories and a `worktrack.mainBranch` setting.
- **Symptom:** a repository without a branch of that name lists no unmerged commits.
- **Cause:** `mainBranch` in `src/git/git.ts` tries only the setting when it is set, and `collect` passes the same setting for every repository.
- **Fix:** fall back to the default branch of a repository that lacks the branch named by the setting, or make the setting a resource setting, read per repository.

## Every refresh reads a log per repository and session

- **Scope:** workspaces with many repositories and many sessions.
- **Symptom:** none measured yet. Each refresh stats one snapshot log for every pair of a session and a repository, also for pairs that the hook never snapshotted.
- **Cause:** `snapshotted` in `src/model/blobs.ts` returns the store of every home worktree, since the extension cannot tell which repositories a session's hook reached.
- **Fix:** measure first. If needed, cache a missing log per refresh generation, or let the hook record its repositories in the store of the project directory's repository.

## A pick across repositories can be partial after a crash

- **Scope:** picks whose changes lie in several repositories.
- **Symptom:** some indexes hold the pick and others do not. A crash while the locks are held also leaves `index.lock` files, so git refuses to work in those worktrees until they are removed.
- **Cause:** `writeIndexes` in `src/git/git.ts` renames the new indexes one after the other. A crash between two renames, or a rename that fails (a Windows process holding an index open), stops halfway.
- **Accepted:** every check that can fail (locks, merges, the building of each new index) runs before the first rename, so only a failure of the renames themselves is left. Git's own index writes have the same window.

## A hook call takes one snapshot per repository

- **Scope:** sessions whose project directory holds many repositories of the view.
- **Symptom:** each tool call waits for one snapshot per repository. When they take longer than the hook's timeout of 10 seconds together, the repositories after that point have no line for the call, and their prompts keep the replay.
- **Cause:** `hooks/snapshot.sh` snapshots the repositories one after the other, each under its own lock.
- **Accepted:** `git add -A` with a seeded index only checks file stats, so a snapshot of an unchanged repository is quick. Snapshotting in parallel would make the order of log lines across repositories harder to reason about.
