# [Feature] Cherry-Pick

The one action for taking work: a commit, a step, Current, local changes, gone work, or a group of rows. It stages the change in the worktree of the current window, without committing.

Follows:
- [Convention] Index only
- [Convention] All or nothing

## [Behavior] Picking a group

- A session, prompt, unit or worktree is picked as one change. Gone work is left out; pick it row by row.
- Picking a worktree includes its commits and local changes. Picking the window's own worktree skips the commits, since they are already there.
- The commit subject or row name is added to the commit message box.

## [Behavior] Picking work that needs earlier work

When the picked change builds on work that is not staged, a dialog lists that work. You choose one:

- **Stage All:** the earlier work and the picked change.
- **Apply Only This:** the picked change alone. The earlier work stays listed.

## [Behavior] Picking work that conflicts

A dialog lists the conflicting files. You can stage them as merge conflicts, which you resolve as usual, or cancel.

## [Behavior] Picking work that is not on disk

Commits, work from other worktrees and gone work are staged but not written to your files. The editor therefore also shows an unstaged change that undoes them. Stage such files by hunk, because staging a whole file would remove the picked change.
