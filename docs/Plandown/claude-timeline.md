# [Feature] Claude timeline
    done: true

Claude's unfinished work, rebuilt from Claude Code's own records. It answers two questions: what changed, and which request changed it.

Follows:
- [Convention] Never invent content
- [Convention] Read-only records

## [Behavior] Steps
    done: true

- Every prompt that changed something has its own steps, even when later prompts changed the same files.
- A prompt's work is split into units of work, as [Behavior] Units of work describes, and into steps, as [Feature] Prompt steps describes.
- Subagent work belongs to the session that started it.

Follows:
- [Convention] Names state the intent

## [Behavior] Current
    done: true

- **Current** is the step Claude is working on right now. Its diff ends at the file on disk.
- It exists only while the session is busy. After that, it is an ordinary step.

## [Behavior] Local changes
    done: true

Each worktree, the main checkout included, has one **Local changes** row. It holds every change Claude did not make, whether it came before or after Claude's work.

## [Behavior] Finished work leaves the list
    done: true

A step is finished once every file it changed is proven to be committed. A finished step disappears on its own.

The proving commit must be newer than the step. For **Unrecorded changes**, it must be newer than the last edit of their prompt, since they may have happened at any moment after it. The commit must lie in the current branch of the file's repository (the branch or detached commit of its home worktree), or be an unmerged commit that the view lists in that repository. Work that the window can reach in neither way stays listed, because the rows after it build on it. A file is proven in either of two ways:

1. The commit holds the file byte for byte as the step left it, and the newest commit of its branch has not reverted the change. The change counts as reverted when it would apply to that commit again cleanly and change it. Later work on the same lines therefore never undoes the proof.
2. A later step of the same worktree changed the file and is proven for it. The later state was built on the earlier one.

A file is also proven when the newest commit of the current branch holds it byte for byte as the step left it, however old that commit is. This covers a file that was changed and changed back: nothing of it is left to pick.

- Staged work is not finished. It stays listed and is marked **Staged**.
- A step that is not finished leaves the list only when you close it or, if it is gone work, when it expires.
- Files ignored by git are never listed.

### [Behavior] Staged work proven by its commit
    done: false

A file is also proven when the step was marked **Staged** when the commit was made, and the commit holds the step's change to the file. A commit holds a change when the change could be taken out of it again cleanly.

## [Behavior] Possibly merged work
    done: true

A step or a **Local changes** row is marked **Possibly merged** when it is not finished, yet its whole change is held by the index of its repository's home worktree, by the newest commit of the current branch, or by the newest commit of its own worktree's branch. This is the fallback for every case that cannot be proven, such as a change that was staged or committed by hand after further edits.

- The step stays listed until you close it.
- The mark is removed as soon as none of them holds the change any more.
- The step can still be picked, like any other row.

Follows:
- [Convention] Marks predict the pick

## [Behavior] Gone work
    done: false

Work that left the disk without being committed (stashed, discarded or checked out again) is gone. It stays in its place on the timeline.

- You can pick it like any other step.
- You can close it like any other step.
- It expires after a set number of days (30 by default).

Work that Claude later rewrote is not gone, and neither is work that was ever committed.
