# [Convention] Index only

In a repository, a pick changes only the git index (the staged content). Files on disk are never written, and unstaged edits never block a pick. The extension creates no commits, branches, stashes or refs.

# [Convention] All or nothing

A pick applies completely or changes nothing. A dialog that is declined changes nothing.

A refusal states each cause in plain words, with a safe way forward. No message ever suggests discarding work.

# [Convention] One command, one behavior

A command with the same name works the same way on every row, with the same dialogs.

# [Convention] Marks predict the pick

A row's mark tells what a pick of that row would do, or that the work has already been taken. It has two parts: a color, and a text to the right of the row name that states the same in words.

The color shows the outcome of the pick:

| Outcome            | Color         | Meaning                                         |
|--------------------|---------------|-------------------------------------------------|
| Clean              | Green         | The change applies cleanly.                     |
| Needs earlier work | Plain         | The change builds on work that is not staged.   |
| Conflicts          | Red           | The change conflicts with the staged content.   |

The state of the work replaces or alters that color:

| State           | Appearance                          | Meaning                                                                         |
|-----------------|-------------------------------------|---------------------------------------------------------------------------------|
| Editing         | Blue, whatever the outcome          | The work is still being edited.                                                 |
| Staged          | Yellow, whatever the outcome        | A pick has put the work into the index.                                         |
| Possibly merged | Purple, whatever the outcome        | A commit seems to contain the work, but nothing proves it.                      |
| Gone            | The row's color, faded              | The work is no longer on disk.                                                  |
| Closed          | The row's color, name struck through | You closed the row. It is visible only while closed rows are shown.             |

Each of the five colors (green, red, blue, yellow, purple) has exactly one meaning. Fading and striking through combine with any of them.

- An outcome is computed exactly as the pick would run, into the same worktree. A group is judged as the one change it applies.
- Editing has the highest priority. It spreads to the groups and the worktree above the row. Staged comes next, then Possibly merged.
- A group is Staged when every row in it is Staged. The same holds for Possibly merged. Any other mix leaves the group with its own outcome.
- A gone or closed row never changes the color of its groups. It is not counted in the rule above either.
- The text names the state and the outcome. An editing, staged or possibly merged row has no outcome to name. A closed row adds the word "Closed".

Follows:
- [Convention] One command, one behavior

# [Convention] Icons show the origin

A row's icon tells who or what started the work:

- A commit was made by Claude or by a person.
- A step was started by a typed prompt, a slash command, a shell command or Claude itself.
- A change in progress is Claude's. Local changes were made by hand.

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
