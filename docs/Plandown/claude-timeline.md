# [Feature] Claude timeline

Claude's unfinished work, rebuilt from Claude Code's own records. It answers two questions: what changed, and which request changed it.

Follows:
- [Convention] Never invent content
- [Convention] Read-only records

## [Behavior] Steps

- Every prompt that changed something has its own steps, even when later prompts changed the same files.
- A prompt's work is split into units and actions. Each step shows only its own part of a file.
- Subagent work belongs to the session that started it.

Follows:
- [Convention] Names state the intent

## [Behavior] Current

- **Current** is the action Claude is doing right now. Its diff ends at the file on disk.
- It exists only while the session is busy. After that, it is an ordinary step.

## [Behavior] Local changes

Each worktree, the main checkout included, has one **Local changes** row. It holds every change Claude did not make, whether it came before or after Claude's work.

## [Behavior] Finished work leaves the list

- A step disappears once its change is staged or committed. The rest stays.
- You can choose to count only commits as finished, so that staged work stays listed.
- Files ignored by git are never listed.

## [Behavior] Gone work

Work that left the disk without being committed (stashed, discarded or checked out again) stays in its place on the timeline, faded.

- You can cherry-pick it like any other step.
- **Forget** removes it from the list.
- It expires after a set number of days (30 by default).

Work that Claude later rewrote is not gone, and neither is work that was ever committed.
