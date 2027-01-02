# [Feature] Work view
    done: true

One view of all unfinished work in the workspace. Every repository of the workspace is part of it, and so is every worktree of those repositories. Their work forms one timeline.

Follows:
- [Convention] Marks predict the pick
- [Convention] Icons show the origin
- [Convention] Quiet view

## [Behavior] Several repositories
    done: true

The view shows the repositories that the editor's Source Control lists for the workspace: the workspace folders, repositories inside them (nested clones and submodules) and a repository that holds a workspace folder. Repositories of files opened from outside the workspace are left out.

- A step that changed files in several of these repositories is one row. Picking it stages each file in its own repository.
- Of each repository, the checkout that the workspace shows is its **home worktree**. Picks of the repository's work go into its index.
- When two workspace folders show two worktrees of one repository, the earlier folder's worktree is the home worktree.
- A file's folder is shown relative to the workspace folder that holds it, so files of several repositories stay apart.

## [Behavior] Linked work
    done: true

Work in a worktree that is not a home worktree, such as one that Claude created for a session or an agent, is listed in the same timeline. It is not grouped under its worktree.

- A step that changed files in several worktrees is split into consecutive rows: first the row of the home worktrees, then one row for each other worktree, named `<step> · <worktree>`.
- A row of linked work shows its worktree and branch before its mark.
- Each such worktree has its own **Local changes** row, named `Local changes · <worktree>`.

### [Behavior] Agent details on linked work
    done: false

A row of linked work also shows how many agents are busy and idle in its worktree. Its tooltip names each agent and its task.

### [Behavior] Agent listing modes
    done: false

You choose which agents are listed: running, recently active, or all.

## [Behavior] Unmerged commits
    done: true

- Commits that Claude made in a linked worktree and that are missing from the main branch are listed first, oldest first, across all repositories. Each shows its worktree and branch. You can change which branch counts as main.
- Commits of the main worktree and commits made by a person are not listed. The git graph already shows them.
- Commits whose changes were already cherry-picked into the main branch are hidden. This can be turned off.
- A commit leaves the list by these rules or by being closed. It can be marked Staged, but never Possibly merged.

### [Behavior] Commits that the current branch holds
    done: false

A commit of another worktree is also hidden once the current branch contains its change. That is the case when the current branch has a commit with an identical patch, or a commit that was made while the row was marked Staged and that holds the row's whole change.

## [Behavior] Grouping
    done: true

Claude's work is grouped by session, then prompt. Worktrees and repositories form no group.

- A group level appears only when it separates two or more things.
- A group with a single child is replaced by that child. The group's name moves in front of the child's name, as with compact folders. A name that the row above already shows is not repeated. A long group name is shortened in front of the child's, so that every name stays readable; the tooltip shows it whole.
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
