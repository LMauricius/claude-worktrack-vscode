# [Feature] Pick
    done: true

The one command for taking work: a commit, a step, Current, local changes, gone work, or a group of rows. It stages each file's change in the index of its repository's home worktree (see [Behavior] Several repositories).

Pick is not `git cherry-pick`. It never commits, it never writes files, and it also takes work that is not a commit.

After a pick, the commit subject or the row name is added to the commit message box.

Follows:
- [Convention] Index only
- [Convention] All or nothing
- [Convention] One command, one behavior

## [Behavior] Picking a group
    done: true

- A session, prompt or unit of work is picked as one change.
- Gone work and hidden rows are left out of a group. Pick gone work row by row.
- Rows marked **Staged** are left out too, so a group pick stages only the work that is still open. To stage such a row again, pick it by itself.
- Rows marked **Possibly merged** are picked with the group, since nothing proves that the index holds them. A part that the index already holds stages nothing.
- Commits of a home worktree are never picked, since its branch already has them.

## [Behavior] Picking across repositories
    done: true

A pick whose changes lie in several repositories stages each of them in its own repository's index, all or nothing.

- The pick is clean only when every repository's part is clean. A conflict in one repository stages nothing anywhere.
- When another git process uses one of the indexes, nothing is staged, and the message names the worktree.
- The row name is added to the commit message box of every repository that the pick changed.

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
    done: true

A change that applies cleanly by itself is staged alone, without a dialog. This holds even when it was made on top of work that is not staged.

When the change conflicts by itself but applies cleanly together with the earlier work it was made on, a dialog lists that earlier work. You choose one of the following:

- **Include earlier work** stages the earlier work and the picked change together.
- **Cancel** changes nothing.

The earlier work is found file by file. Starting at each conflicting file, the pick goes back through the rows that changed the file before, newest first, until it reaches a state that the index already holds. Staging a row stages all of its files, so the other files of every row found are followed back as well.

- Hidden rows are passed over. They are never staged, but the rows before them still count.
- The earlier work of a group leaves out the rows of the group itself.
- **Include earlier work** adds the names of the earlier rows to the commit message box, in the order they were made, before the name of the picked row. Each name goes only to the repositories that its row changes.

Follows:
- [Convention] Marks predict the pick

## [Behavior] Picked work is marked Staged
    done: true

- Once a pick has put a row into the index, that row is marked **Staged**. A picked group marks every row it staged, and **Include earlier work** also marks the earlier work.
- Only a pick sets the mark. Work that you stage by hand is not marked **Staged**; once the index holds it, it is marked **Possibly merged** instead.
- The mark is all that changes. The row stays listed, in its place.
- The mark tells about the indexes of the home worktrees. A window on other worktrees shows its own marks.
- A row that spans several repositories is **Staged** while every index it changed still holds its pick.
- The mark holds only while the row shows the change that was picked. When Claude goes on editing a picked **Current**, the row loses the mark once its change grows, and it shows its outcome again.
- The **Staged** marks of an index are removed at the moment that index becomes empty (nothing is staged any more), whether through a commit or through unstaging. Until then the marks stay, even when you unstage a part by hand.
- A staged row can be picked again by itself. The pick runs as on any other row, so it restores a part that was unstaged by hand. A pick of its group skips it.

Follows:
- [Convention] Marks predict the pick

## [Behavior] Picking work that conflicts
    done: false

A change conflicts when it conflicts by itself and also together with the earlier work it was made on (see [Behavior] Picking work that needs earlier work). A dialog lists the conflicting files. You choose one of the following:

- Stage the files as merge conflicts, which you resolve as usual.
- Cancel, which changes nothing.

## [Behavior] Picking work that is not on disk
    done: true

Commits, work from other worktrees and gone work are staged, but they are not written to your files. For these files, the editor therefore also shows an unstaged change that undoes the pick.

Stage such a file by hunk. Staging the whole file would remove the picked change from the index.
