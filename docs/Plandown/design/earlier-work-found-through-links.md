# [Design] Earlier work found through links
    done: true

Every change of a file links to the change before it in the same worktree, when it starts exactly where that change ended. A pick follows these links back to find the earlier work that a conflicting change was made on.

## Links

The links are made once per refresh, right after the rows are built and before hidden rows are left out. The changes of each worktree are visited in fold order (commits, steps, then local changes). A change links to the previous change of the same path when its before side is that change's after side, byte for byte.

- A link holds the earlier row itself, so hidden and left-out rows stay reachable.
- Nothing links to a change that ends at the working file. Such a change is always the newest one of its file: Current is the last step, and Local changes leave out the files of a step that ends at the disk.
- A missing link breaks the chain. The content that the change was made on then comes from no listed row, for example from edits by hand, or from a file that a prompt left out.

Links follow the position of the rows, not the content they produce. A revert, or equal content in two worktrees, therefore never links a change to the wrong row. Work proven finished is always the oldest part of a file's changes (rule 2 of [Behavior] Finished work leaves the list), so it never leaves a hole in the middle of a chain.

## Judging a pick

Marks and picks share one function, `judge` in `src/pick/engine.ts`:

1. Fold the picked rows alone. A clean fold gives the outcome Clean.
2. Otherwise, collect the earlier work. From every picked change in a conflicting file, follow the links back. The walk stops at a row whose after side the index already holds, at a row of the pick itself, or where the links end. It passes over hidden rows. Each row it takes adds all of its changes to the walk, since staging the row stages all of its files.
3. Fold the earlier work and the picked rows together, in fold order. A clean fold gives Needs earlier work. Any other result gives Conflicts.

The second fold runs only for a change that conflicts. When every link is exact and the walk ends at the index, each change lands on its own before side. The fold then needs no merge at all.

A pick asks before it stages earlier work. After the dialog, it reads the indexes again and folds the same rows once more, so the pick never overwrites a change made to an index while the dialog was open.

## Limits

- Links never cross worktrees. The commits and steps of a worktree link only among themselves.
- Only file content links rows. A change that calls a function that an earlier row added in another file does not need that row, as far as the pick can tell.

Implements:
- [Behavior] Picking work that needs earlier work
- [Convention] Marks predict the pick
