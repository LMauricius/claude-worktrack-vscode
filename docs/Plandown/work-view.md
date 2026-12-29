# [Feature] Work view

One view of all unfinished work in the repository. The main checkout's rows sit at the top level. Every other worktree has its own row, followed by its work.

Follows:
- [Convention] Marks predict the pick
- [Convention] Icons show the origin
- [Convention] Quiet view

## [Behavior] Worktrees and agents

- A worktree row shows its branch and how many agents are busy or idle. Its tooltip names each agent and its task.
- You choose which agents are listed: running, recently active, or all.

## [Behavior] Unmerged commits

- Commits missing from the main branch are listed first, oldest first. You can change which branch counts as main.
- Commits whose changes were already cherry-picked into the main branch are hidden. This can be turned off.
- A commit of another worktree is also hidden once the current branch contains its change. That is the case when the current branch has a commit with an identical patch, or a commit that was made while the row was marked Staged and that holds the row's whole change.
- A commit leaves the list by these rules or by being closed. It can be marked Staged, but never Possibly merged.

## [Behavior] Grouping

Claude's work is grouped by session, then prompt, then unit of work. A unit of work is a subagent, a task, a self-started job (such as handling a finished background task), or everything else in the prompt.

- A group level appears only when it separates two or more things.
- A group with a single child is replaced by that child. The group's name moves in front of the child's name, as with compact folders.
- Changed files show as a flat list or a folder tree.

## [Behavior] Row order

Rows are in time order. A pick never reorders them. Only their marks change. Finished and closed rows leave.

## [Behavior] Work outside worktrees

Changes Claude makes to files under no worktree are listed separately. Nothing marks them as finished, so they stay for a limited time. They cannot be picked, but they can be closed.

## [Behavior] Navigation

- Clicking a row focuses and expands it. Clicking it again collapses or expands it.
- Clicking a file previews its diff. You can also open the diff in a regular tab, or open the file itself.
- Clicking **Current** makes the focus follow the newest work, even after it turns into a step or a commit. Clicking another row ends this.
- Clicking never changes anything. Commands are in the context menu.
