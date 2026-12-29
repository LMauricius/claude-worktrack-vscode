# Claude Worktrack

## Intention

Claude Code can change a lot of code in a short time, across several sessions, subagents and git worktrees. Much of that work sits outside the main branch, where it is easy to lose track of. Claude Worktrack shows all of it, tells you which request each change came from, and lets you take exactly the pieces you want.

It rests on three promises:

1. **Nothing is lost from sight.** Work stays listed until it is staged, committed or deliberately forgotten.
2. **Nothing of yours is put at risk.** Taking work only stages it. Your files are never touched.
3. **You write the history.** Claude Worktrack creates no commits, branches or stashes.

## Overview

Claude Worktrack is a view inside your editor. For every worktree of a repository, it shows one timeline of the work that has not reached the main branch.

```mermaid
flowchart TD
    W[Worktree] --> C[Unmerged commits]
    W --> T[Claude's work]
    W --> L[Local changes]
    T --> S[Session] --> P[Prompt] --> U[Unit of work] --> St[Step] --> F[Changed files]
```

| Row           | What it holds                                                |
|---------------|--------------------------------------------------------------|
| Commit        | A commit that the main branch does not have yet.             |
| Step          | One change Claude made, named after what it was meant to do. |
| Current       | What Claude is doing right now.                              |
| Local changes | Everything in the worktree that Claude did not do.           |

The color of a row tells you what happens when you take it: it applies cleanly, it needs earlier work, it conflicts, it is still being edited, or it is no longer on disk. **Cherry-Pick** then stages that row, or a whole group of rows, in your current worktree.

## Details

The behavior is specified in [Plandown](Plandown/):

| Topic                                       | File                                              |
|---------------------------------------------|---------------------------------------------------|
| Layout, grouping and navigation             | [work-view.md](Plandown/work-view.md)             |
| Steps, Current, local changes and gone work | [claude-timeline.md](Plandown/claude-timeline.md) |
| Staging work                                | [cherry-pick.md](Plandown/cherry-pick.md)         |
| Jumping to a session or worktree            | [show.md](Plandown/show.md)                       |
| Rules that apply everywhere                 | [conventions.md](Plandown/conventions.md)         |
