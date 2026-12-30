# [Convention] Index only

In a repository, a pick changes only the git index (the staged content). Files on disk are never written, and unstaged edits never block a pick. The extension creates no commits, branches, stashes or refs.

# [Convention] All or nothing

A pick applies completely or changes nothing. A dialog that is declined changes nothing.

A refusal states each cause in plain words, with a safe way forward. No message ever suggests discarding work.

# [Convention] One command, one behavior

A command with the same name works the same way on every row, with the same dialogs.

# [Convention] Marks predict the pick

A row's mark tells what a pick of that row would do. It has two parts: a color, and a text to the right of the row name that states the same in words.

The color shows the outcome of the pick:

| Outcome            | Color         | Meaning                                         |
|--------------------|---------------|-------------------------------------------------|
| Clean              | Green         | The change applies cleanly.                     |
| Needs earlier work | Plain         | The change builds on work that is not staged.   |
| Conflicts          | Warning color | The change conflicts with the staged content.   |

The state of the work changes that color:

| State   | Color                       | Meaning                              |
|---------|-----------------------------|--------------------------------------|
| Editing | Blue, whatever the outcome  | The work is still being edited.      |
| Gone    | The outcome's color, faded  | The work is no longer on disk.       |

- An outcome is computed exactly as the pick would run, into the same worktree. A group is judged as the one change it applies.
- Editing has the highest priority. It spreads to the groups and the worktree above the row.
- A gone row never changes the mark of its groups.
- The text names the state and the outcome. An editing row has no outcome to name.

Follows:
- [Convention] One command, one behavior

# [Convention] Icons show the origin

A row's icon tells who or what started the work:

- A step was started by a typed prompt, a slash command, a shell command or Claude itself.
- A change in progress is Claude's. Local changes were made by hand.
- A commit belongs to the project, whoever made it. It always shows the commit icon.

A row that replaced its group shows the group's icon.

# [Convention] Names state the intent

A name reads like a commit subject. It comes from the first source that has one:

1. The title of the plan Claude presented.
2. The single task Claude tracked.
3. The previous name, when the prompt is a follow-up such as "yes, do it".
4. The prompt's first sentence, without openers such as "please".
5. The changed file names.

When several steps share one intent, their group carries it, and each step is named after its own change. Naming works offline. The full prompt is in the tooltip.

# [Convention] Never invent content

When the records are incomplete, show a coarser result: merged steps, or the recorded patch. Never guess a change. Never credit a change to the wrong request without saying so.

# [Convention] Read-only records

Claude Code's files are only read.

# [Convention] Quiet view

Show only what separates or informs. Empty rows, empty groups and worktrees with nothing to show are hidden.
