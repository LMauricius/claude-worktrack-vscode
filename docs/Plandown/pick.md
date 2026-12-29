# [Feature] Pick

The one command for taking work: a commit, a step, Current, local changes, gone work, or a group of rows. It stages the change in the index of the current window's worktree.

Pick is not `git cherry-pick`. It never commits, it never writes files, and it also takes work that is not a commit.

After a pick, the commit subject or the row name is added to the commit message box.

Follows:
- [Convention] Index only
- [Convention] All or nothing
- [Convention] One command, one behavior

## [Behavior] Picking a group

- A session, prompt, unit of work or worktree is picked as one change.
- Gone work is left out of a group. Pick it row by row.
- Picking a worktree includes its commits and its local changes. Picking the window's own worktree skips the commits, since they are already there.

## [Behavior] Picking work that needs earlier work

When the picked change builds on work that is not staged, a dialog lists that work. You choose one of the following:

- **Stage All** stages the earlier work and the picked change.
- **Apply Only This** stages the picked change alone. The earlier work stays listed.

## [Behavior] Picking work that conflicts

A dialog lists the conflicting files. You choose one of the following:

- Stage the files as merge conflicts, which you resolve as usual.
- Cancel, which changes nothing.

## [Behavior] Picking work that is not on disk

Commits, work from other worktrees and gone work are staged, but they are not written to your files. For these files, the editor therefore also shows an unstaged change that undoes the pick.

Stage such a file by hunk. Staging the whole file would remove the picked change from the index.
