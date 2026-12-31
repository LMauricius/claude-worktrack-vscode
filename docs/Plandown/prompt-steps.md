# [Feature] Prompt steps
    done: true

A single prompt often makes several changes. Its work is split into steps, so that you can read, pick and close each change on its own. Steps are rebuilt from the edits recorded in the session's transcript, between the two checkpoints that frame the prompt.

Parent:
- [Feature] Claude timeline

Follows:
- [Convention] Never invent content
- [Convention] Read-only records
- [Convention] Names state the intent

## [Behavior] One step per intent
    done: true

Claude usually announces a change in a short text before it makes it. A step holds the edits that follow one such text, up to the next one.

- Edits made before Claude's first text form the prompt's opening step.
- A subagent's edits form steps of their own. They are split by the subagent's texts in the same way.
- Steps are listed in the order of their first edit. A step shows only its own part of each file.
- A prompt with a single step is replaced by that step.
- Picking a prompt applies all of its steps in order. The result is the same as the prompt's whole change.

## [Behavior] Edits that cannot be split
    done: true

The edits of each file are replayed in order, starting from the file as it was when the prompt began. Sometimes the records do not allow a clean split:

- a recorded edit does not match the file it was made on;
- two steps edit the same file in turns, for example while a subagent works alongside.

From that point to the end of the prompt, the file's change is shown as one change in the step where the split ended. Its tooltip names the steps whose edits it also holds. The prompt's other files are still split.

Follows:
- [Convention] Never invent content

## [Behavior] Shell edits
    done: true

Claude also changes files through shell commands. When a command's result records what it changed, those changes belong to the step during which the command ran, like the edits of any other tool.

- A file that the command created starts absent, and a file that it deleted ends absent.
- Claude Code keeps no backup of most files that only shell commands touch. The state of such a file at the start of a prompt is rebuilt by undoing the recorded edits, starting from the file's next known state: its backup in a later checkpoint, or else the file on disk.
- Claude Code backs a file up at its first edit by another tool. A backup made during a prompt therefore already holds the shell edits made before it. Those edits are undone from the backup, so each command keeps its own change.
- When an edit cannot be undone, the prompt's change of the file cannot be split into steps. It is listed as **Unrecorded changes** at the start of the prompt, from the state that the rows above it leave the file in to the file's next known state. The tooltip says why.
- A start rebuilt this way still holds the prompt's shell edits that left no recorded diff. They are listed the same way, as **Unrecorded changes** at the start of the prompt, up to the rebuilt start.
- Both need a next known state that holds no later work. A file on disk that changed after the prompt ended may hold such work, so the prompt lists nothing at its start for it. Its change shows under **Local changes** instead.
- The first row of a file starts from `HEAD` when `HEAD`'s version of the file was committed before Claude's first recorded edit of it. Otherwise it starts from the end of the newest earlier step, even a finished one, because a later commit may lack the change and a pick from `HEAD` would take that commit out again. Without such a step, nothing is listed.
- A file that the command changed without a recorded diff ends that step's exact part. Its change from there on is shown as described in [Behavior] Edits that cannot be split.

Follows:
- [Convention] Never invent content

## [Behavior] Unrecorded changes
    done: true

When a file at the start of the next prompt differs from the result of its recorded edits, the difference is listed as a step named **Unrecorded changes**. It closes the prompt. Typical causes are edits made by hand between two prompts, and shell commands that record no diff.

- Its icon shows work done by hand.
- The last prompt of a session has no next state. Its unrecorded changes are listed under **Local changes**.
- When exactly one step of the prompt ran a command whose changes were not recorded (its diff was unavailable, or it ran in the background), the unrecorded changes are credited to that step instead. Its tooltip says so. A file that a later step also changed stays under **Unrecorded changes**.

Follows:
- [Convention] Never invent content

Follows:
- [Convention] Icons show the origin
- [Convention] Never invent content

## [Behavior] Steps while Claude is working
    done: true

A busy session's prompt is split while Claude works on it.

- The newest step is **Current**. Its change ends at the file on disk.
- Earlier steps end at their recorded states, like those of any finished prompt.
- When Claude starts a new step, the previous Current becomes an ordinary step. It keeps its place and its marks. A **Staged** mark stays only while the change is still the one that was picked.
