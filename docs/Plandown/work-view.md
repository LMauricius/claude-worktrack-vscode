# [Feature] Work view
    done: true

One view of all unfinished work in the repository. The main checkout's rows sit at the top level. Every other worktree has its own row, followed by its work.

Follows:
- [Convention] Marks predict the pick
- [Convention] Icons show the origin
- [Convention] Quiet view

## [Behavior] Worktrees and agents
    done: true

A worktree row shows its branch and how many agents are busy.

### [Behavior] Agent details on worktree rows
    done: false

A worktree row also shows how many agents are idle. Its tooltip names each agent and its task.

### [Behavior] Agent listing modes
    done: false

You choose which agents are listed: running, recently active, or all.

## [Behavior] Unmerged commits
    done: true

- Commits that Claude made in a linked worktree and that are missing from the main branch are listed first, oldest first. You can change which branch counts as main.
- Commits of the main worktree and commits made by a person are not listed. The git graph already shows them.
- Commits whose changes were already cherry-picked into the main branch are hidden. This can be turned off.
- A commit leaves the list by these rules or by being closed. It can be marked Staged, but never Possibly merged.

### [Behavior] Commits that the current branch holds
    done: false

A commit of another worktree is also hidden once the current branch contains its change. That is the case when the current branch has a commit with an identical patch, or a commit that was made while the row was marked Staged and that holds the row's whole change.

## [Behavior] Grouping
    done: true

Claude's work is grouped by session, then prompt.

- A group level appears only when it separates two or more things.
- A group with a single child is replaced by that child. The group's name moves in front of the child's name, as with compact folders.
- Changed files show as a flat list.

### [Behavior] Units of work
    done: false

Within a prompt, work is grouped by unit of work. A unit of work is a subagent, a task, a self-started job (such as handling a finished background task), or everything else in the prompt.

### [Behavior] Folder tree of changed files
    done: false

Changed files can also show as a folder tree.

## [Behavior] Row order
    done: true

Rows are in time order. A pick never reorders them. Only their marks change. Finished and closed rows leave.

## [Behavior] Work outside worktrees
    done: false

Changes Claude makes to files under no worktree are listed separately. Nothing marks them as finished, so they stay for a limited time. They cannot be picked, but they can be closed.

## [Behavior] Navigation
    done: true

- Clicking a row focuses and expands it. Clicking it again collapses or expands it.
- Clicking a file previews its diff. You can also open the diff in a regular tab, or open the file itself.
- Clicking a row never changes anything. Commands are in the context menu; **Pick** also appears as a button when you hover over a row.

### [Behavior] Following Current
    done: false

Clicking **Current** makes the focus follow the newest work, even after it turns into a step or a commit. Clicking another row ends this.
