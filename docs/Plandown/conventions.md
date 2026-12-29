# [Convention] Index only

Picking changes only the git index (the staged content). Files on disk are never written, and unstaged edits never block a pick. The extension creates no commits, branches or stashes.

# [Convention] All or nothing

A pick applies completely or changes nothing. A refusal states each cause in plain words, with a safe way forward. No message ever suggests discarding work.

# [Convention] One action, one behavior

An action with the same name works the same way on every row, with the same dialogs.

# [Convention] Colors predict the pick

| Look | Meaning |
|---|---|
| Green | Applies cleanly. |
| Plain | Needs earlier work. |
| Warning color | Conflicts with the staged content. |
| Blue | Still being edited. |
| Faded | No longer on disk. |

- A color is computed exactly as the pick would run, into the same worktree. A group is judged as the one change it applies.
- Blue overrides other colors, and spreads to the groups and worktree above.
- A gone row that would conflict uses the warning color. Gone rows never color their groups.

Follows:
- [Convention] One action, one behavior

# [Convention] Icons show the origin

A row's icon tells who or what started the work:

- A commit made by Claude or by a person.
- A step started by a typed prompt, a slash command, a shell command or Claude itself.
- A change in progress by Claude, or local changes made by hand.

A group that replaced its parent shows the parent's icon.

# [Convention] Names state the intent

A name reads like a commit subject. It comes from the first source that has one:

1. The title of the plan Claude presented.
2. The single task Claude tracked.
3. The prompt's first sentence, without openers such as "please".
4. The previous name, for a follow-up such as "yes, do it".
5. The changed file names.

When several steps share one intent, their group carries it and each step is named after its own action. Naming works offline. The full prompt is in the tooltip.

# [Convention] Never invent content

When the records are incomplete, show a coarser result: merged steps, or the recorded patch. Never guess a change or credit it to the wrong request without saying so.

# [Convention] Read-only records

Claude Code's files are only read.

# [Convention] Quiet view

Show only what separates or informs. Empty rows, empty groups and idle worktrees without work are hidden.
