# Known issues: reconstructing Claude's work

Each entry states what goes wrong, why, and what is planned. **Accepted** marks a limit with no planned fix, together with the reason.

Many entries depend on whether a prompt is covered by snapshot hooks ([Behavior] Shell edits with snapshot hooks). The scopes below use these terms:

- **Covered prompts:** prompts whose every hooked call has its snapshots. Their files inside the session's worktree come from the snapshots.
- **Prompts without snapshots:** every other prompt, as well as the files outside the session's worktree in a covered prompt. These prompts are rebuilt from the recorded edits. This includes sessions recorded before the hooks were installed, sessions that ran while the hooks were missing, and prompts in which a hook gave up.
- **All prompts:** both kinds.

## Shell commands can change files without a recorded diff

- **Scope:** prompts without snapshots.
- **Symptom:** a file that a prompt changes only through the shell has no step. Its change is listed in one of these places, or nowhere:
  - as Unrecorded changes at the prompt's start, when the file has no backup;
  - under Unrecorded changes of a closed prompt, when a checkpoint tracks the file;
  - only under Local changes, when the file on disk changed after the prompt ended, and only until a later step edits the file. From then on it is a gap between sessions (see "Gaps between sessions are not listed").
- **Cause:** a Bash result without `bashEditDiff` is read as a command that changed nothing. Claude Code 2.1.345 wrote no `bashEditDiff` for a `python3 - <<EOF` script that edited three tracked files. One session wrote none in 73 Bash results, 17 of which edited tracked files, while another session of the same version and command style wrote one for every edit.
- **Accepted:** the records do not hold the change. Covered prompts credit it to the right step.

## Derived starts trust the disk

- **Scope:** prompts without snapshots, for files that no later covered prompt of the same session anchors. A covered prompt anchors the prompts before it at its first snapshot tree.
- **Symptom:** an edit by hand or by another session ends up in a file's start. When it does not overlap the recorded hunks, the Unrecorded changes at the prompt's start list it as Claude's (as long as the disk has not changed since the prompt ended). When it overlaps them, the undo fails and the prompt leaves the file out. The change then shows under Local changes only while no step edits the file later; otherwise it is listed nowhere, and the later steps start from content that no row can stage, so their picks conflict.
- **Cause:** a file without a backup gets its start by undoing its recorded edits from a later state, often the disk. Anchors never come from another session, even when a later session's checkpoint holds the exact state to undo from.
- **Accepted:** the undo has no other source of truth. Anchoring at other sessions' checkpoints is possible but not planned.

## Deleted files without a backup are not split into steps

- **Scope:** prompts without snapshots.
- **Symptom:** the prompt lists the file's whole change as Unrecorded changes at its start, and the prompts before it leave the file out. When the file's next known state is the disk, only Local changes lists the change.
- **Cause:** undoing a deletion needs the final newline of the removed text, which the hunks do not carry.
- **Accepted:** the records do not hold it. Covered prompts know the deleted content exactly.

## Unrecorded shell changes of untracked files

- **Scope:** prompts without snapshots.
- **Symptom:** a change that a command made to a file no checkpoint lists leaves no trace in the prompt. It shows only under Local changes.
- **Cause:** the command's diff was unavailable, or it ran in the background, and no checkpoint names the file.
- **Accepted:** the records do not hold it. Snapshots include untracked files.

## MCP tools are never candidates

- **Scope:** prompts without snapshots.
- **Symptom:** files that an MCP tool changed stay under Unrecorded changes instead of in the tool's step.
- **Cause:** an MCP result does not tell whether the tool changed files, so it never becomes the single candidate.
- **Accepted:** the records do not hold it. The hooks snapshot MCP calls, so covered prompts credit their changes to their step.

## Missing backups hide a file in every step

- **Scope:** prompts without snapshots.
- **Symptom:** when one backup of a file has vanished, no step lists the file.
- **Cause:** all backups of one file are hashed by one git call (`backups` in `src/model/blobs.ts`), and a missing file fails the whole call.
- **Fix:** hash the backups that still exist, and break the file's chain only at the missing one, as a failed replay does.

## Unlisted checkpoint files are inferred

- **Scope:** prompts without snapshots.
- **Symptom:** some files of a prompt show up under Local changes instead of in its steps.
- **Cause:** Claude Code sometimes never writes a prompt's file list, so the files first appear in the next checkpoint as version v. The start is taken from backup v-1 when that backup was made during the prompt, or as absent when v is 1 and a Write result of the prompt created the file. Other files cannot be placed.
- **Accepted:** the records do not hold the list.

## Current prompt's tracked files are inferred

- **Scope:** the live prompt, without snapshots.
- **Symptom:** none while the naming scheme holds. Should Claude Code change it, the live prompt's files would lose their starts until the prompt ends.
- **Cause:** Claude Code lists the files a prompt tracked only when the prompt ends. Until then, a backup is found by its file name (`<first 16 hex of sha256(absolute path)>@v<version>`). The scheme was verified on real data, but it is undocumented.
- **Accepted:** there is no other source until the prompt ends.

## Gaps between sessions are not listed

- **Scope:** all prompts.
- **Symptom:** a manual edit made after session A's last prompt and before session B first touches the file is in no row. While the index lacks it, a pick of B's step needs a merge, which conflicts whenever B's edits lie next to the edit's lines.
- **Cause:** the edit ends up in B's start: in its derived start without snapshots, or in its first snapshot tree with them. Neither A's last step nor Local changes holds it.
- **Fix:** none planned yet. A fix would list the difference between a file's end in the newest earlier step and its start in the next step, across sessions, as Unrecorded changes before the later step.

## A gap after a newer commit may conflict

- **Scope:** all prompts.
- **Symptom:** when `HEAD`'s version of a file was committed after Claude's first recorded edit of it, the Unrecorded changes at a prompt's start begin at the end of the newest earlier step instead of `HEAD`. The pick conflicts wherever the commit's lines lie next to the gap's, although no work is lost. Without an earlier step, the gap is not listed.
- **Cause:** the gap's base is the newest earlier step, which predates the commit.
- **Accepted:** a conflict is reported and nothing is staged wrongly.

## Interleaved sessions on one file

- **Scope:** all prompts.
- **Symptom:** when two sessions change the same file at the same time, one session's step can hold the other's edits. Nothing marks such a step.
- **Cause:** without snapshots, a checkpoint of one session can hold the other's edits. With snapshots, a change made while a call is open is credited to that call, whoever made it.
- **Accepted:** neither the records nor the snapshots tell who made a change.

## The single candidate may take edits by hand

- **Scope:** all prompts.
- **Symptom:** the step that ran every command with unrecorded changes (or, in a covered prompt, every background command) also takes edits made by hand in the same span.
- **Cause:** the two cannot be told apart. The step's tooltip says so.
- **Accepted:** the tooltip warns about it.

## Text between the tool calls of one message

- **Scope:** all prompts.
- **Symptom:** when one message holds a text after a tool call, the earlier calls of that message are credited to the later text's step. This happened in 2 of 3670 messages in the transcripts tried.
- **Cause:** an edit or call is placed after the last text before its line.
- **Accepted:** rare, and the pick is unaffected.

## Late subagent writes do not reach closed prompts

- **Scope:** all prompts.
- **Symptom:** a subagent edit whose result line is written after the next prompt started, yet carries an earlier time, is left out of its prompt. Its change shows in a later step or in Local changes.
- **Cause:** a closed prompt is computed once and cached.
- **Accepted:** rare, and the change stays listed elsewhere.

## Prompts without a checkpoint are absorbed

- **Scope:** all prompts.
- **Symptom:** the edits of a prompt that got no checkpoint (for example one after a prompt that changed nothing) are listed as steps of the previous checkpointed prompt. Nothing says so.
- **Cause:** checkpoints bound the prompts.
- **Fix:** none planned yet. A possible approach bounds prompts by their user lines as well, so that such a prompt becomes its own group.

## States made only by a merge commit prove nothing

- **Scope:** all prompts.
- **Symptom:** a step whose result first appears in a conflict resolution stays listed until it is closed.
- **Cause:** both history reads in `src/git/git.ts` pass `--no-merges`.
- **Fix:** read the proof history (`historyStates`) with `--diff-merges=first-parent` instead of `--no-merges`. A merge then contributes the states it produced on the branch, including its resolution. The commit list keeps `--no-merges`.

## Transcript folders with another drive-letter case

- **Scope:** Windows. Not verified.
- **Symptom:** sessions that were started in a path whose drive letter has another case (`c:\` instead of `C:\`) are not read, so their work shows under Local changes.
- **Cause:** transcript folders are found by comparing mangled paths with `===` and `startsWith` (`transcripts` in `src/records/locate.ts`), and the watcher globs in `src/extension.ts` use the same mangled names.
- **Fix:** on Windows, compare the mangled names case-insensitively, and watch both cases of the drive letter.

## Files with a newline in their name

- **Scope:** all prompts.
- **Symptom:** the batched hashing of working files fails for every file of its batch.
- **Cause:** `git hash-object --stdin-paths` reads one path per line.
- **Fix:** hash such paths one by one with `hash-object --path`, outside the batch.

## Non-UTF-8 file names

- **Scope:** all prompts.
- **Symptom:** such files are listed under names with replacement characters. Whether their picks fail has not been tested.
- **Cause:** paths are decoded as UTF-8 throughout.
- **Accepted:** rare in practice; a fix would carry paths as bytes through every layer.

## Sessions started outside the workspace are not read

- **Scope:** all prompts.
- **Symptom:** work that a session started outside every worktree and workspace folder did inside a worktree shows up under Local changes.
- **Cause:** transcripts are found by the session's working directory.
- **Accepted:** finding them would mean reading every transcript of every project.

## Claude's edits below a symbolic link or inside a nested repository are not listed

- **Scope:** all prompts.
- **Symptom:** the steps leave such files out, unless the nested repository is one the view shows.
- **Cause:** git refuses to stage such paths in the outer worktree.
- **Accepted:** they belong to another repository, or to no path git can stage.
