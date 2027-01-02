# Known issues: pick

Each entry states what goes wrong, why, and what is planned. **Accepted** marks a limit with no planned fix, together with the reason.

## A pick can stage less than its steps hold

- **Scope:** prompts without snapshots (see the scopes in [records.md](records.md)).
- **Symptom:** a pick stages a step's later edits without an earlier shell edit of the same file, or it conflicts. Nothing warns about the missing edit. The working file keeps it, so `git status` shows it as unstaged. A commit made from the view misses it, and discarding the unstaged changes afterwards would lose it.
- **Cause:** a shell edit without a recorded diff stays in the start that is undone from the file's next known state. When the file on disk changed after the prompt ended, no row lists that edit (see "Shell commands can change files without a recorded diff" in [records.md](records.md)). The later steps are then picked from a start that holds the edit, while the index lacks it.
- **Accepted:** the records do not hold the edit. Snapshot hooks remove the gap for covered prompts.

## Steps carry no file modes

- **Scope:** all prompts.
- **Symptom:** a `chmod` that Claude ran is listed under Local changes instead of in its step. A file that Claude created with the executable bit is staged as `100644`; its bit then shows up under Local changes.
- **Cause:** a step's changes carry `mode: "100644"` and no `beforeMode` (`stepRow` in `src/model/timeline.ts`). An existing entry therefore keeps its mode, and a new one gets `100644`. Transcripts hold no modes. Snapshot trees do, but `diffTrees` in `src/git/git.ts` keeps only the blob ids. It also drops every record whose blob stays the same (`if (from !== to)`), so a mode-only change never reaches a step.
- **Fix (covered prompts):**
  1. `TreeChange` gains `fromMode` and `toMode`. `diffTrees` keeps a record whose blob is the same but whose mode differs.
  2. A `Side` with a blob gains an optional `mode`. `snapChains` in `src/model/rebuild.ts` fills it from the tree changes.
  3. `stepRow` sets `mode` and `beforeMode` when both sides carry one. The pick engine already merges modes three-way.
  4. Prompts without snapshots keep the current behavior, since their records hold no modes.

## Symlinks in Local changes are not listed

- **Scope:** Local changes.
- **Symptom:** a changed or new symbolic link never appears in the view, and no pick can stage it.
- **Cause:** `localRow` in `src/model/timeline.ts` skips links, because hashing the working file follows the link and would stage the target's content.
- **Fix:** hash the link's target path as a blob (`hash-object -w --no-filters --stdin`) with mode `120000`. The pick engine must then treat a link as a single value: it stages the link when the index holds the change's before side, and it reports a conflict otherwise, without a text merge.

## A pick that changes nothing can be marked Clean

- **Scope:** rows that end at a working file (Local changes, and the Current step).
- **Symptom:** such a row shows Clean, although its pick would stage nothing. The mark should be Possibly merged.
- **Cause:** `simulate`, as `computeMarks` in `src/view/marks.ts` runs it, does not hash working files. A change that ends at the disk therefore always counts as staging something. A Local changes row whose files are already staged by hand is still caught by the file-by-file test.
- **Fix:** resolve the working files in the marks' `simulate` with the same cached `storeDisk` that the Possibly merged test already uses (see "Marks store working files as blobs"), so that `empty` compares real blob ids.

## A vanished working file is reported as a conflict

- **Scope:** rows that end at a working file.
- **Symptom:** when a working file is deleted between a refresh and a pick, the pick reports a conflict instead of a stale view.
- **Cause:** `blobOf` in `src/pick/engine.ts` turns every failed `storeDisk` into a conflict.
- **Fix:** when `storeDisk` fails with `ENOENT`, the pick is refused as stale, writes nothing, and triggers a refresh.

## Pruned objects are still expected

- **Scope:** all rows.
- **Symptom:** after `git gc --prune=now`, marks and picks that need a pruned blob fail until the window is reloaded.
- **Cause:** blob ids stay cached for the lifetime of the window (`backupBlobs`, `textBlobs` and `treeDiffs` in `src/model/blobs.ts`, `diskBlobs` in `src/model/timeline.ts`).
- **Fix:** when git reports a missing object, empty these caches and refresh once. A second failure is reported as usual.

## Git 2.43 or newer is required

- **Scope:** picks that need a merge.
- **Symptom:** with an older git, such picks fail, and the error only shows in the output channel.
- **Cause:** the merge uses `git merge-file --object-id`, which git 2.43 introduced.
- **Fix:** check `git version` once on activation. With an older git, show one message that names the required version.

## Short race between reading and writing the index

- **Scope:** every pick.
- **Symptom:** when something else stages the same path between the pick's read of the index and its write, the pick overwrites that entry.
- **Cause:** the pick reads the index, prepares every entry, and then writes all of them with one `git update-index --index-info`. The write itself is atomic, but git offers no compare-and-swap on index entries.
- **Accepted:** the window lasts a few milliseconds, and git has no primitive that closes it.

## CRLF files with text=auto and another conversion

- **Scope:** paths with `text=auto` whose index entry holds a CR and that also have a `filter`, `ident` or `working-tree-encoding` attribute.
- **Symptom:** an unchanged file differs from `HEAD`, so its picks need a merge.
- **Cause:** no `hash-object` option reproduces what git stages for such a path. The file is hashed with its end-of-line conversion.
- **Accepted:** the combination is rare, and the pick still writes correct content.

## Marks store working files as blobs

- **Scope:** Local changes rows, and steps that end at the disk.
- **Symptom:** every changed, tracked working file of such a row is written to the object database once per saved version. These loose objects stay until git prunes them.
- **Cause:** the Possibly merged test merges blobs, and `git merge-file --object-id` needs them in the object database.
- **Accepted:** git's own garbage collection removes them, and they never become reachable.

## Changes inside nested repositories are not listed

- **Scope:** Local changes.
- **Symptom:** a changed submodule pointer is left out. So are the files of a nested repository that the view does not show, for example one deeper than the git extension's scan depth (`git.repositoryScanMaxDepth`).
- **Cause:** such changes cannot be staged as blobs of the outer worktree. A nested repository that the view shows lists its own changes.
- **Accepted:** git stages them in their own repository, and raising the scan depth adds the repository to the view.
