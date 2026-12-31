# [Bug] Backups made during a prompt already hold its earlier shell edits
    done: true

When a shell command changes a file that no checkpoint tracks yet, and Claude later edits the same file with a tool in the same prompt, Claude Code makes the file's first backup at that tool edit. The backup therefore already holds the shell command's change.

Both start resolvers treat that backup as the file's state at the start of the prompt (`time: cp.time`): `withUnlisted` for closed prompts and the `resolve` of `lastPrompt`. The shell edit is then replayed onto content that already holds it. Its hunk no longer matches, the chain breaks at the first edit, and the whole change of the file goes to the shell command's step, starting at the backup. The shell command's own change is part of that step's before side, so no row holds it.

A pick of the step merges onto content that lacks the shell change. It conflicts when the later tool edit touches the lines the command wrote, which is the usual case. When the command created the file, the index lacks the path and the pick always conflicts. Local changes does not list the missing change either, since the step ends at the file's current state.

Found in real data: session `1671634c`, `model.ts`. A Bash edit at 18:43:32 was followed by an Edit at 18:43:39. Backup v1 has the mtime of the Edit, holds every added line of the Bash hunk, and the hunk's old side does not match it.

## Completion criteria

The shell command's step owns its own change, and a pick of the session's rows in order stages the file without conflicts.

## Proposed fixes

1. **Use the backup as an anchor (chosen).** Give a backup found by `withUnlisted` or `latestBackups` its mtime as its time. The edits made before that time are undone from the backup with `derive`, which already exists for files without a backup; the later edits replay forward from it as before. When the undo fails, the change up to the backup is a gap (see the next bug), and the edits after the backup stay split into steps.
2. **Skip the earlier edits.** Use the mtime only to skip edits made before the backup, as `feed` already does for listed backups. This is a one-line change, but the shell change still belongs to no row. Rejected as a fix; it only avoids the broken chain.

Breaks:
- [Behavior] Picking one session's rows in order
- [Behavior] Shell edits
- [Convention] Never invent content

# [Bug] A file left out of a prompt breaks the later prompts that edit it
    done: true

A prompt leaves out a file without a backup when its edits cannot be undone from the anchor: a deletion, a Write that did not create the file, a shell edit without hunks, or a hunk that does not undo. The prompts before it lose the file too, because their anchor is unknown.

A later prompt of the same session can still derive the file from the disk. Its steps then start from content that holds every left-out change, yet no row stages those changes. Local changes does not list them, because the later prompt's step ends at the file on disk.

Picking the session's rows top down therefore reaches the later step with an index that lacks the earlier changes. The pick conflicts when the changes are adjacent, and always when the left-out prompt created or deleted the file (for example `rm f` followed by a Write of `f`). Otherwise the merge silently drops the left-out changes from the staged result.

The known issue "Derived starts trust the disk" describes this only for a later session. It happens within one session as well.

## Completion criteria

The rows of one session form an unbroken chain per file: each row's before side is the after side of the row above it that changed the file, or the content of `HEAD` for the first one.

## Proposed fixes

1. **List the gap in the prompt that lost the file (chosen).** When a prompt leaves a file out, it gets an Unrecorded changes entry for that file. The entry runs from the last state known before it (the newest earlier listed state, else the file in the worktree's `HEAD`) to its anchor, with a note that says why the edits could not be split. The earlier prompts keep leaving the file out, so the change is listed once, and in time order. An anchor read from a file on disk that changed after the prompt ended gives no entry: on real data, the undo from such a disk failed mostly because later sessions had changed the file, and the entry would have claimed their work. The same entry opens a prompt whose undone start holds shell edits without a recorded diff.
2. **Check every file's chain in the timeline.** After `unfinished`, walk each file's listed changes in fold order and insert a gap row wherever a before side differs from the previous after side. This would also cover the gaps between sessions. It is a second mechanism on top of the replay, though, which the pitfalls warn against; keep it in mind only if the gaps prove too varied to fix at their source.

Breaks:
- [Behavior] Picking one session's rows in order
- [Behavior] Shell edits
- [Behavior] Steps

# [Bug] Work committed in an altered form stays listed and conflicts
    done: true

A step is finished only when a commit holds its file byte for byte, and it is Possibly merged only when its change can be taken out of a tree again cleanly. Neither holds when the commit contains the step's change in another form:

- a pre-commit hook or formatter rewrote the lines the step changed;
- the commit also holds edits by hand next to the step's lines (`git commit -a`).

The step stays listed with the mark Conflicts. In the window's own worktree, its pick conflicts with `HEAD`, which already holds the work. In a linked worktree, the commit row comes first in the view, so a top-down pick stages the altered form first and the step that came before the commit conflicts with it.

The later steps of the same file are not affected: their before side is the committed content, since Claude's next edits were made on it.

## Completion criteria

A step whose change was committed in an altered form leaves the list as finished, and the later rows of the file still pick cleanly.

## Proposed fixes

1. **Let Unrecorded changes be proven from the prompt's last edit (chosen).** The rewrite usually shows up as the prompt's Unrecorded changes (the step's state, then the formatted state in the next checkpoint). That change is committed byte for byte, but its time is the next checkpoint, which is newer than the commit, so it is never proven. Measure it from the time of the prompt's last edit instead, since the change may have happened at any moment after it. Rule 2 of [Behavior] Finished work leaves the list then proves the steps before it as well.
2. **Accept the next recorded state as proof.** A step is proven when the next recorded state of its file (the next step's before side, or the next checkpoint) is committed byte for byte. This also covers a rewrite inside one prompt, where no Unrecorded changes row exists, but it changes the proof rule of the specification.

Breaks:
- [Behavior] Picking one session's rows in order
- [Behavior] Finished work leaves the list
- [Behavior] Possibly merged work

# [Bug] Commits that are not listed still hide their steps
    done: true

Steps are proven finished by commits of any worktree's branch, but only Claude's unmerged commits of linked worktrees are listed. A commit can prove a step without being listed when:

- it was made in the main worktree, while the window is a linked worktree;
- it carries no `noreply@anthropic.com` trailer, for example because Claude Code's co-author attribution is turned off, or because a person made it;
- the main branch already has it (or its patch), while the window's branch does not.

The proven steps leave the list, and so does the commit. A later step of the same file starts from the committed content. In the window, no row stages that content, so the later step's pick conflicts whenever it touches the committed lines, and always when the commit created the file.

The first case also follows the specification: [Behavior] Finished work leaves the list accepts the branch of the step's own worktree, which is the main branch here.

## Completion criteria

A step that a commit proves is hidden only when the window's branch holds that commit, or when the commit itself is listed in the window.

## Proposed fixes

1. **Prove only what the window can reach (chosen).** Build the history of states from the window's branch alone. A commit of another worktree proves a step only when that commit is listed as a row, since a top-down pick then stages it first. The timeline needs the window's worktree as an input for this, and the specification of finished work changes accordingly.
2. **List every commit that proves something.** Keep the proof rule, and list an unmerged commit of any worktree (whatever its author) whenever it proves a step. The view grows, and the main worktree's own commits would show up in linked windows, which [Behavior] Unmerged commits excludes on purpose.

Breaks:
- [Behavior] Picking one session's rows in order
- [Behavior] Finished work leaves the list
- [Behavior] Unmerged commits

# [Bug] A reverted commit still proves the steps it held
    done: true

The history of states keeps every state a path ever had in a commit since the oldest step. A step proven by such a commit stays hidden after a later commit reverted it, although no branch tip holds the work any more.

A later step of the same file starts from the reverted content. Its pick merges onto `HEAD`, which lacks that content, and conflicts when the later step touches the reverted lines. The earlier step that would fix this is hidden.

## Completion criteria

A step whose proving state was reverted on the branch is listed again.

## Proposed fixes

1. **Require the tip to still hold the state.** A file is proven by rule 1 only while the branch tip's tree holds the proven state, or a newer state of a later step that is itself proven (rule 2). Rejected: on real data it brought back every committed step of a file whose tip came from work that no listed step recorded (11 rows, 8 of them conflicting). Testing whether the tip still holds the change by a clean reverse merge brought back nearly as many.
2. **Detect revert commits.** Look for a later commit that restores the step's before side. This only catches exact reverts, not a revert mixed with other changes. Rejected.
3. **Test whether the change applies to the tip again (chosen).** A file is proven by rule 1 unless the step's change would apply to the branch tip cleanly and change it. A revert, exact or mixed, leaves the lines that the change needs, so the step is listed again and its pick is clean. Later work on the same lines makes the change conflict, so it never counts as a revert. On real data, no committed step came back.

Breaks:
- [Behavior] Picking one session's rows in order
- [Behavior] Finished work leaves the list

# [Bug] A Staged mark outlives the change that a pick of Current staged
    done: true

A pick of Current stages the file on disk at that moment. Claude may then go on editing the same step. When the next step starts, the former Current keeps its Staged mark, as [Behavior] Steps while Claude is working specifies, but its change now ends at a later recorded state. The index holds only the part that existed at the pick.

A user who picks the rows in order skips the row marked Staged. The next step of the same file starts from the later state, so its pick conflicts with the index whenever it touches the lines that changed after the pick.

## Completion criteria

A row stays marked Staged only while the change it shows is the change that was picked.

## Proposed fixes

1. **Store what the pick staged (chosen).** Keep, with each Staged id, a key of the row's change at the moment of the pick: the after side of each file, with a working file stored as the blob the pick staged. A Staged mark whose key no longer matches the row is ignored, and the row falls back to its outcome (Clean, Conflicts or Possibly merged). The store keeps one short string more per staged row.
2. **Never mark Current as Staged.** Simpler, but a pick of Current would then look as if nothing happened, and the specification lists Current among the rows that keep their Staged mark. Rejected.

Breaks:
- [Behavior] Picking one session's rows in order
- [Behavior] Picked work is marked Staged
- [Behavior] Steps while Claude is working
- [Convention] Marks predict the pick

# [Bug] Line ending conversion makes unchanged files differ from HEAD
    done: true

Every recorded state is hashed with `git hash-object --path`, which applies the clean filters and the end-of-line conversion of the path. `git status` and `git diff` skip the conversion for a file whose index content already has CRLF line ends. `git hash-object` does not.

With a file committed with CRLF and `core.autocrlf` set to `input` or `true`, the unchanged file therefore hashes to a different blob than `HEAD`. The first step of such a file never matches the index, and its pick runs a 3-way merge in which every line differs by its line end. The merge conflicts, although the step applies cleanly. The Possibly merged test fails in the same way.

Verified with git 2.56: a file committed as `a\r\nb\r\n` is clean in `git status` after `core.autocrlf=input`, `git hash-object --path=f f` gives a blob that differs from `HEAD:f`, and `git merge-file --object-id` of `HEAD:f`, that blob and an edited copy exits with 1.

A changed `.gitattributes` (for example a new `text=auto`) without renormalizing has the same effect.

## Completion criteria

An unchanged file hashes to its `HEAD` blob, whatever the line ending settings, and a step's pick on such a file is clean.

## Proposed fixes

1. **Follow git's own rule for CRLF in the index (chosen).** Git leaves line ends alone when the conversion is automatic (`core.autocrlf`, or `text=auto`) and the index entry already holds a CR. Do the same: read the index entry's blob once per blob id (cached), and when it holds a CR, hash without the conversion. Tried with git 2.56: `-c core.autocrlf=false` covers `core.autocrlf` and keeps clean filters, but not `text=auto`. For `text=auto`, `--no-filters` matches git when the path has no `filter`, `ident` or `working-tree-encoding` attribute; with one of them, the file is hashed as before (a known issue).
2. **Hash through `git add`.** Stage each state into a temporary index file (`GIT_INDEX_FILE`) and read its entry back, which applies exactly git's rules. It is exact, but it costs a process and an index write per state, and it reads the real index to copy it. Use it as the fallback if the first approach cannot match git in every case.

Breaks:
- [Behavior] Picking one session's rows in order
- [Feature] Pick
- [Behavior] Possibly merged work
