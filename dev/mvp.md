# Minimum viable implementation

This file tracks which parts of the [specification](../docs/Plandown/) the first usable version covers. It is a working note for development, not user documentation.

## Selected features

| Feature or behavior | Spec | Status |
|---|---|---|
| Work view: main worktree at the top level, one row per linked worktree with its branch and busy count | work-view | done |
| Unmerged commits, oldest first, with the main branch setting and the cherry-pick filter | work-view | done |
| Grouping by session and prompt; a session with one row is replaced by it | work-view | done |
| Row order from stable data (a session's first prompt, a step's checkpoint) | work-view | done |
| Steps rebuilt from checkpoints; the last prompt replayed from recorded edits | claude-timeline | done |
| Current: the busy session's last prompt, ending at the disk, marked Editing | claude-timeline | done |
| Local changes per worktree | claude-timeline | done |
| Finished work leaves the list (rules 1 and 2), ignored files are never listed | claude-timeline | done |
| Pick for commits, steps, Current, local changes, sessions and worktrees: one engine, index only, all or nothing | pick | done |
| Conflicting picks are refused with the files and a safe next step | pick | done |
| Staged marks, cleared when the index becomes empty | pick | done |
| The picked row's name is added to the commit message box | pick | done |
| Marks: Clean, Conflicts, Editing, Staged, Closed, computed by the pick engine | conventions | done |
| Possibly merged mark (the window's index, its HEAD or the row's own worktree's HEAD holds the whole change) | claude-timeline | done |
| Close, Reopen, Show Closed | close | done |
| Show for a worktree (opens its window) | show | done |
| File diffs (preview on click, Open Diff, Open File) over immutable blob documents | work-view | done |
| Icons by origin | conventions | done |
| Names from the prompt's first sentence, follow-ups and file names | conventions | done |

## Deferred

These parts of the specification are not implemented yet. Each one needs more than a small change, or data that has not been verified.

- Needs earlier work: the plain mark and the **Stage All** / **Apply Only This** dialog. Such picks are refused as conflicts for now.
- Staging conflicts as merge conflicts (stage 1/2/3 entries). The working file would lack the markers, so resolving "as usual" would stage the wrong content.
- Gone mark, gone work expiry, rule 3 of finished work (staged at commit time).
- Units of work (subagents, tasks, self-started jobs) as their own group level.
- Work outside worktrees.
- Show for a session (its terminal tab).
- Agent listing modes (running, recent, all) and the agent tooltip of worktree rows.
- Folder tree layout for changed files.
- Clicking Current to follow the newest work.
- Hiding a commit of another worktree once the current branch holds its change.
- Names from plan titles and tracked tasks.
- Faded (gone) and struck-through (closed) row names: the tree API has no such styling, so "Closed" is shown as text.

Known limitations of the implemented parts are listed in [known-issues](../known-issues/).
