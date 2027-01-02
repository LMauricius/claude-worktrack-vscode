# Claude Worktrack

## Intention

Claude Code can change a lot of code in a short time, across several sessions, subagents and git worktrees. Much of that work sits outside the main branch, where it is easy to lose track of. Claude Worktrack shows all of it, tells you which request each change came from, and lets you take exactly the pieces you want.

It rests on three promises:

1. **Nothing is lost from sight.** Work stays listed until you close it or it is proven to be committed. Staging only marks it. Work that is no longer on disk stays until it is closed or expires.
2. **Nothing of yours is put at risk.** Picking work only stages it. Your files are never touched.
3. **You write the history.** Claude Worktrack creates no commits, branches or stashes.

## Overview

Claude Worktrack is a view inside your editor. It shows one timeline of the work that has not reached the main branch, across every repository of your workspace and every worktree of those repositories.

```mermaid
flowchart TD
    W[Workspace] --> C[Unmerged commits]
    W --> T[Claude's work]
    W --> L[Local changes]
    T --> S[Session] --> P[Prompt] --> U[Unit of work] --> St[Step] --> F[Changed files]
    F --> R[Files of several repositories]
```

| Row           | What it holds                                                |
|---------------|--------------------------------------------------------------|
| Commit        | A commit by Claude in a linked worktree, not yet in main.    |
| Step          | One change Claude made, named after what it was meant to do. |
| Current       | The step Claude is working on right now.                     |
| Local changes | Everything in a worktree that Claude did not do.             |

The mark of a row tells you what happens when you pick it: it applies cleanly, it needs earlier work, or it conflicts. The mark also tells whether the work is still being edited, is already staged, is possibly merged, or is no longer on disk. **Pick** then stages that row, or a whole group of rows, in the index of each file's repository.

## Terms

| Term          | Meaning                                                                                              |
|---------------|------------------------------------------------------------------------------------------------------|
| Repository    | A git repository of the workspace: a workspace folder, a repository inside one, or one that holds one. |
| Worktree      | A git worktree of a repository. The main checkout is one of them.                                    |
| Home worktree | The worktree of a repository that the workspace shows. Picks of that repository go into its index.   |
| Linked work   | Work in a worktree that is not a home worktree, such as one that Claude created.                     |
| Main branch   | The branch that commits are measured against.                                                        |
| Session       | One Claude Code conversation. The work of its subagents belongs to it.                               |
| Prompt        | One request in a session: a typed prompt, a slash command, a shell command, or one Claude started.   |
| Unit of work  | A part of a prompt's work: a subagent, a task, a self-started job, or everything else.               |
| Step          | One change Claude made with one intent.                                                              |
| Current       | The step that is in progress.                                                                        |
| Local changes | The changes in a worktree that Claude did not make.                                                  |
| Gone work     | Work that left the disk without being committed.                                                     |
| Current branch | The branch of a home worktree. Picks of its repository go into its index.                          |
| Finished work | Work that is proven to be committed. It leaves the list.                                             |
| Staged        | The mark (blue, struck through) of work that a pick has put into the index. It stays listed.                       |
| Possibly merged | The mark (purple, struck through) of work that a commit seems to contain, without proof. It stays listed. |
| Row           | One line of the view.                                                                                |
| Group         | A row that holds other rows: a session, a prompt or a unit of work.                                  |
| Command       | Something you run on a row from its context menu, such as **Pick**, **Close**, **Reopen** or **Show**. **Pick** is also a button shown on hover. |
| Pick          | The command that stages a row's change. "A pick" is one run of it.                                   |
| Mark          | The color and text of a row that predict its pick, or tell that the work was already taken.          |
| Close         | The command that hides a row from the list. **Reopen** brings it back.                               |

## Specification

The behavior is specified as a [Plandown](Plandown/) folder. A feature is something you can do or see, a behavior tells how a feature acts in one situation, and a convention is a rule that holds across features. A design explains how one of them is implemented, and why.

Every task has a `done` property. It tells whether the task's own text is implemented; each subtask has its own.

| Topic                                       | File                                              |
|---------------------------------------------|---------------------------------------------------|
| Layout, grouping and navigation             | [work-view.md](Plandown/work-view.md)             |
| Steps, Current, local changes and gone work | [claude-timeline.md](Plandown/claude-timeline.md) |
| Splitting a prompt into steps               | [prompt-steps.md](Plandown/prompt-steps.md)       |
| Staging work                                | [pick.md](Plandown/pick.md)                       |
| Hiding work                                 | [close.md](Plandown/close.md)                     |
| Jumping to a session or worktree            | [show.md](Plandown/show.md)                       |
| Rules that apply everywhere                 | [conventions.md](Plandown/conventions.md)         |
| How parts are implemented, and why          | [design/](Plandown/design/)                       |

The constraints on any implementation, and the failures they come from, are in [pitfalls.md](pitfalls.md).
