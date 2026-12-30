# [Feature] Prompt steps
    done: false

A single prompt often makes several changes. Its work is split into steps, so that you can read, pick and close each change on its own. Steps are rebuilt from the edits recorded in the session's transcript, between the two checkpoints that frame the prompt.

Parent:
- [Feature] Claude timeline

Follows:
- [Convention] Never invent content
- [Convention] Read-only records
- [Convention] Names state the intent

## [Behavior] One step per intent
    done: false

Claude usually announces a change in a short text before it makes it. A step holds the edits that follow one such text, up to the next one.

- Edits made before Claude's first text form the prompt's opening step.
- A subagent's edits form steps of their own. They are split by the subagent's texts in the same way.
- Steps are listed in the order of their first edit. A step shows only its own part of each file.
- A prompt with a single step is replaced by that step.
- Picking a prompt applies all of its steps in order. The result is the same as the prompt's whole change.

## [Behavior] Edits that cannot be split
    done: false

The edits of each file are replayed in order, starting from the file as it was when the prompt began. Sometimes the records do not allow a clean split:

- a recorded edit does not match the file it was made on;
- two steps edit the same file in turns, for example while a subagent works alongside.

From that point to the end of the prompt, the file's change is shown as one change in the step where the split ended. Its tooltip names the steps whose edits it also holds. The prompt's other files are still split.

Follows:
- [Convention] Never invent content

## [Behavior] Unrecorded changes
    done: false

When a file at the start of the next prompt differs from the result of its recorded edits, the difference is listed as a step named **Unrecorded changes**. It closes the prompt. Typical causes are edits made by hand between two prompts, and shell commands that record no diff.

- Its icon shows work done by hand.
- The last prompt of a session has no next state. Its unrecorded changes are listed under **Local changes**.

Follows:
- [Convention] Icons show the origin
- [Convention] Never invent content

## [Behavior] Steps while Claude is working
    done: false

A busy session's prompt is split while Claude works on it.

- The newest step is **Current**. Its change ends at the file on disk.
- Earlier steps end at their recorded states, like those of any finished prompt.
- When Claude starts a new step, the previous Current becomes an ordinary step. It keeps its place and its marks, such as **Staged**.
