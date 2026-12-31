# [Feature] Pick
    done: true

The one command for taking work: a commit, a step, Current, local changes, gone work, or a group of rows. It stages the change in the index of the current window's worktree.

Pick is not `git cherry-pick`. It never commits, it never writes files, and it also takes work that is not a commit.

After a pick, the commit subject or the row name is added to the commit message box.

Follows:
- [Convention] Index only
- [Convention] All or nothing
- [Convention] One command, one behavior

## [Behavior] Picking a group
    done: true

- A session, prompt, unit of work or worktree is picked as one change.
- Gone work and closed rows are left out of a group. Pick gone work row by row.
- Picking a worktree includes its commits and its local changes. Picking the window's own worktree skips the commits, since they are already there.

## [Behavior] Changes apply in the order they were made
    done: false

A pick that takes several rows applies their changes file by file. For each file, the changes are applied in the order of their first edit, whichever session made them. Each change then lands on the content it was made on.

- This matters when sessions ran at the same time. A session that started earlier can contain edits that build on a later session's edits of the same file. Ordered by session, such a pick would conflict.
- The order of the rows in the view stays the same. Only the order in which a pick applies the changes follows the edits.
- Commits still come first and local changes last.

Follows:
- [Convention] Marks predict the pick

## [Behavior] Picking one session's rows in order
    done: false

When one session made all of a worktree's listed work, picking its rows one by one, from top to bottom, never conflicts. Each row's change starts where the rows above it left the file, so every pick applies onto what the earlier picks staged.

- This holds for every kind of row: commits, steps, Unrecorded changes and Local changes, whichever tool made the change.
- Work that leaves the list as finished is held by the window's branch, so no later row depends on it.
- A row marked **Staged** or **Possibly merged** can be skipped, since the index already holds its change.

Follows:
- [Convention] Marks predict the pick

## [Behavior] Picking work that needs earlier work
    done: false

When the picked change builds on work that is not staged, a dialog lists that work. You choose one of the following:

- **Stage All** stages the earlier work and the picked change.
- **Apply Only This** stages the picked change alone. The earlier work is not marked as staged.

## [Behavior] Picked work is marked Staged
    done: true

- Once a pick has put a row into the index, that row is marked **Staged**. A picked group marks every row it staged, and **Stage All** also marks the earlier work.
- Only a pick sets the mark. Work that you stage by hand is not marked **Staged**; once the index holds it, it is marked **Possibly merged** instead.
- The mark is all that changes. The row stays listed, in its place.
- The mark tells about the index of the window's worktree. A window on another worktree shows its own marks.
- The mark holds only while the row shows the change that was picked. When Claude goes on editing a picked **Current**, the row loses the mark once its change grows, and it shows its outcome again.
- Every **Staged** mark is removed at the moment the index becomes empty (nothing is staged any more), whether through a commit or through unstaging. Until then the marks stay, even when you unstage a part by hand.
- A staged row can be picked again. The pick runs as on any other row, so it restores a part that was unstaged by hand.

Follows:
- [Convention] Marks predict the pick

## [Behavior] Picking work that conflicts
    done: false

A dialog lists the conflicting files. You choose one of the following:

- Stage the files as merge conflicts, which you resolve as usual.
- Cancel, which changes nothing.

## [Behavior] Picking work that is not on disk
    done: true

Commits, work from other worktrees and gone work are staged, but they are not written to your files. For these files, the editor therefore also shows an unstaged change that undoes the pick.

Stage such a file by hunk. Staging the whole file would remove the picked change from the index.
