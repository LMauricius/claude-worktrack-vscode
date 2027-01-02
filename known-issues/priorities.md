# Known issues by priority

The topic files describe each issue in full. This list orders them by what they can cost a user:

1. **Misleading:** a mark or a pick can make a user miss work, or the behavior is unverified.
2. **Wrong view:** rows, marks or icons are wrong or missing, while the index stays safe.
3. **Speed and memory.**

Within a priority, the entries are in the planned order of work. The accepted limits come last, since no fix is planned for them.

## Priority 1: misleading

1. [Possibly merged is tested file by file](view.md#possibly-merged-is-tested-file-by-file)
2. [Not tried inside VS Code yet](view.md#not-tried-inside-vs-code-yet)
3. [A pick can stage less than its steps hold](pick.md#a-pick-can-stage-less-than-its-steps-hold) (accepted for prompts without snapshots; the hooks remove it)

## Priority 2: wrong view

1. [Commits can be marked Possibly merged](view.md#commits-can-be-marked-possibly-merged)
2. [Steps carry no file modes](pick.md#steps-carry-no-file-modes)
3. [A pick that changes nothing can be marked Clean](pick.md#a-pick-that-changes-nothing-can-be-marked-clean)
4. [States made only by a merge commit prove nothing](records.md#states-made-only-by-a-merge-commit-prove-nothing)
5. [Transcript folders with another drive-letter case](records.md#transcript-folders-with-another-drive-letter-case)
6. [Missing backups hide a file in every step](records.md#missing-backups-hide-a-file-in-every-step)
7. [Symlinks in Local changes are not listed](pick.md#symlinks-in-local-changes-are-not-listed)
8. [File order inside a step can change between refreshes](view.md#file-order-inside-a-step-can-change-between-refreshes)
9. [Slash commands behind a caveat block get the prompt icon](view.md#slash-commands-behind-a-caveat-block-get-the-prompt-icon)
10. [A row that replaced its group keeps its own icon](view.md#a-row-that-replaced-its-group-keeps-its-own-icon)
11. [A vanished working file is reported as a conflict](pick.md#a-vanished-working-file-is-reported-as-a-conflict)
12. [Pruned objects are still expected](pick.md#pruned-objects-are-still-expected)
13. [Git 2.43 or newer is required](pick.md#git-243-or-newer-is-required)
14. [Files with a newline in their name](records.md#files-with-a-newline-in-their-name)
15. [Step names are Claude's first sentence](view.md#step-names-are-claudes-first-sentence)
16. [Hook lists compare paths as strings](workspace.md#hook-lists-compare-paths-as-strings)
17. [The main branch setting applies to every repository](workspace.md#the-main-branch-setting-applies-to-every-repository)
18. [Gaps between sessions are not listed](records.md#gaps-between-sessions-are-not-listed) (no fix planned yet)
19. [Prompts without a checkpoint are absorbed](records.md#prompts-without-a-checkpoint-are-absorbed) (no fix planned yet)

## Priority 3: speed and memory

1. [Every worktree is watched recursively](resources.md#every-worktree-is-watched-recursively)
2. [The first scan opens all transcripts at once](resources.md#the-first-scan-opens-all-transcripts-at-once)
3. [Two caches have no limit](resources.md#two-caches-have-no-limit)
4. [Closed rows are never forgotten](resources.md#closed-rows-are-never-forgotten)
5. [A closed prompt reads overlapping subagents in full](resources.md#a-closed-prompt-reads-overlapping-subagents-in-full)
6. [Every refresh reads a log per repository and session](workspace.md#every-refresh-reads-a-log-per-repository-and-session)
7. [Refresh frequency while Claude works](view.md#refresh-frequency-while-claude-works) (measure first)

## Decisions needed

- [Closed rows are stored per workspace](view.md#closed-rows-are-stored-per-workspace)

## Accepted limits

- Pick:
  - [Short race between reading and writing the index](pick.md#short-race-between-reading-and-writing-the-index)
  - [CRLF files with text=auto and another conversion](pick.md#crlf-files-with-textauto-and-another-conversion)
  - [Marks store working files as blobs](pick.md#marks-store-working-files-as-blobs)
  - [Changes inside nested repositories are not listed](pick.md#changes-inside-nested-repositories-are-not-listed)
- Records, prompts without snapshots:
  - [Shell commands can change files without a recorded diff](records.md#shell-commands-can-change-files-without-a-recorded-diff)
  - [Derived starts trust the disk](records.md#derived-starts-trust-the-disk)
  - [Deleted files without a backup are not split into steps](records.md#deleted-files-without-a-backup-are-not-split-into-steps)
  - [Unrecorded shell changes of untracked files](records.md#unrecorded-shell-changes-of-untracked-files)
  - [MCP tools are never candidates](records.md#mcp-tools-are-never-candidates)
  - [Unlisted checkpoint files are inferred](records.md#unlisted-checkpoint-files-are-inferred)
  - [Current prompt's tracked files are inferred](records.md#current-prompts-tracked-files-are-inferred)
- Records, all prompts:
  - [A gap after a newer commit may conflict](records.md#a-gap-after-a-newer-commit-may-conflict)
  - [Interleaved sessions on one file](records.md#interleaved-sessions-on-one-file)
  - [The single candidate may take edits by hand](records.md#the-single-candidate-may-take-edits-by-hand)
  - [Text between the tool calls of one message](records.md#text-between-the-tool-calls-of-one-message)
  - [Late subagent writes do not reach closed prompts](records.md#late-subagent-writes-do-not-reach-closed-prompts)
  - [Non-UTF-8 file names](records.md#non-utf-8-file-names)
  - [Sessions started outside the repository are not read](records.md#sessions-started-outside-the-repository-are-not-read)
  - [Claude's edits below a symbolic link or inside a nested repository are not listed](records.md#claudes-edits-below-a-symbolic-link-or-inside-a-nested-repository-are-not-listed)
- Workspace:
  - [A pick across repositories can be partial after a crash](workspace.md#a-pick-across-repositories-can-be-partial-after-a-crash)
  - [A hook call takes one snapshot per repository](workspace.md#a-hook-call-takes-one-snapshot-per-repository)
- View and resources:
  - [Old, unproven steps stay listed](view.md#old-unproven-steps-stay-listed)
  - [A cold start hashes every replayed state](resources.md#a-cold-start-hashes-every-replayed-state)
  - [Snapshot stores grow while their session exists](resources.md#snapshot-stores-grow-while-their-session-exists)
