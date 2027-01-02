# [Convention] Index only
    done: true

In a repository, a pick changes only the git index (the staged content). Files on disk are never written, and unstaged edits never block a pick. The extension creates no commits, branches, stashes or refs.

# [Convention] All or nothing
    done: true

A pick applies completely or changes nothing. A dialog that is declined changes nothing.

A refusal states each cause in plain words, with a safe way forward. No message ever suggests discarding work.

# [Convention] One command, one behavior
    done: true

A command with the same name works the same way on every row, with the same dialogs.

# [Convention] Marks predict the pick
    done: false

A row's mark tells what a pick of that row would do, or that the work has already been taken. It has two parts: a color, and a text to the right of the row name that states the same in words.

The color shows the outcome of the pick:

| Outcome            | Color         | Meaning                                                                         |
|--------------------|---------------|---------------------------------------------------------------------------------|
| Clean              | Green         | The change applies cleanly by itself.                                           |
| Needs earlier work | Plain         | The change conflicts by itself, but applies cleanly with the earlier work it was made on. |
| Conflicts          | Red           | The change conflicts even with the earlier work it was made on.                 |

The state of the work replaces or alters that color:

| State           | Appearance                          | Meaning                                                                         |
|-----------------|-------------------------------------|---------------------------------------------------------------------------------|
| Editing         | Yellow, whatever the outcome        | The work is still being edited.                                                 |
| Staged          | Blue, name struck through           | A pick has put the work into the index.                                         |
| Possibly merged | Purple, name struck through         | The index or a commit seems to contain the work, but nothing proves it.         |
| Gone            | The row's color, faded              | The work is no longer on disk.                                                  |
| Closed          | The row's color, name struck through | You closed the row. It is visible only while closed rows are shown.             |

Each of the five colors (green, red, yellow, blue, purple) has exactly one meaning. Fading combines with any of them. Striking through marks work that is taken or set aside (Staged, Possibly merged and Closed), so it combines with any color as well.

- An outcome is computed exactly as the pick would run, into the same worktree. A group is judged as the one change it applies.
- Editing has the highest priority. It spreads to the groups and the worktree above the row. Staged comes next, then Possibly merged.
- A group is Staged when every row in it is Staged. The same holds for Possibly merged. Any other mix leaves the group with its own outcome.
- That outcome is computed from the rows that are neither Staged nor closed, since a pick of the group leaves those out.
- A row whose pick would stage nothing is Possibly merged too, since the index already holds its whole change. This covers a group whose rows cancel out, such as a file that was created and later deleted.
- A gone or closed row never changes the color of its groups. It is not counted in the rule above either.
- The text names the state and the outcome. An editing, staged or possibly merged row has no outcome to name. A closed row adds the word "Closed".

Follows:
- [Convention] One command, one behavior

# [Convention] Icons show the origin
    done: true

A row's icon tells who or what started the work:

- A step was started by a typed prompt, a slash command, a shell command or Claude itself.
- A change in progress is Claude's. Local changes were made by hand.
- A row that is still being edited shows a spinner instead. So do the groups above it, since Editing spreads to them.
- A commit belongs to the project, whoever made it. It always shows the commit icon.

## [Convention] Icons of rows that replaced their group
    done: false

A row that replaced its group shows the group's icon.

# [Convention] Names state the intent
    done: true

A name reads like a commit subject. It comes from the first source that has one:

1. The previous name, when the prompt is a follow-up such as "yes, do it".
2. The prompt's first sentence, without openers such as "please".
3. The changed file names.

Naming works offline. The full prompt is in the tooltip.

A session takes the name that `/resume` shows for it: the title you gave it with `/rename`, else the title Claude Code generated. Without either, it is named after its first prompt.

## [Convention] Names from plans and tasks
    done: false

Two sources come before all others, in this order:

1. The title of the plan Claude presented.
2. The single task Claude tracked.

## [Convention] Names of steps that share an intent
    done: false

When several steps share one intent, their group carries it, and each step is named after its own change.

# [Convention] Never invent content
    done: true

When the records are incomplete, show a coarser result: merged steps, or the recorded patch. Never guess a change. Never credit a change to the wrong request without saying so.

# [Convention] Read-only records
    done: true

Claude Code's files are only read.

There is one exception. **Install Snapshot Hooks** adds hook entries to Claude Code's user settings, and **Remove Snapshot Hooks** takes them out again, as [Behavior] Snapshot hooks describes. Both change nothing else in the settings, and they only run when you choose them.

# [Convention] Quiet view
    done: true

Show only what separates or informs. Empty rows, empty groups and worktrees with nothing to show are hidden.
