# Known issues: speed and memory

Each entry states what goes wrong, why, and what is planned. **Accepted** marks a limit with no planned fix, together with the reason.

## Every worktree is watched recursively

- **Scope:** every window.
- **Symptom:** a write in an ignored directory (dependencies, build output) schedules a full refresh. Each directory of a worktree outside the workspace may take a watch handle of the operating system. The common git directory is watched recursively too, so every object that a snapshot hook writes reaches the extension as an event; the `GIT_STATE` filter drops it only after delivery.
- **Cause:** `watch` in `src/extension.ts` uses the pattern `**` on each worktree of every repository and on each common git directory.
- **Fix:**
  1. Drop events below ignored directories. The list comes from `git ls-files -o -i --directory --exclude-standard`, once per refresh.
  2. Watch the common git directory with narrow patterns (`HEAD`, `index`, `packed-refs`, `refs/**`, `worktrees/*/HEAD`, `worktrees/*/index`, `worktrack/*/log`) instead of `**`.

## The first scan opens all transcripts at once

- **Scope:** the first refresh of a window.
- **Symptom:** a project with hundreds of large transcripts allocates all scan buffers and file handles together.
- **Cause:** `collect` in `src/workspace/collect.ts` runs `rebuildSession` for every transcript in one `Promise.all`. Each scan is bounded to 4 MiB, but nothing bounds their number. Each session now also reads its snapshot log.
- **Fix:** run `rebuildSession` through a concurrency limit (for example 8 at a time), like the spawn limit in `src/git/git.ts`.

## Two caches have no limit

- **Scope:** the lifetime of the window.
- **Symptom:** memory grows with every transcript ever scanned, also after it was deleted.
- **Cause:** `scans` in `src/records/transcript.ts` is a plain `Map`. `empties` in `src/git/git.ts` is one too, and it also keeps a failed lookup of the empty blob for good.
- **Fix:** turn `scans` into an `Lru`, as the other caches are. Remove an entry of `empties` when its promise rejects.

## Closed rows are never forgotten

- **Scope:** the stored closed rows.
- **Symptom:** the stored list keeps the ids of rows that left the view long ago, and the whole list is rewritten on every close.
- **Cause:** `Store` never prunes ids, since other windows may still show them.
- **Fix:** store each id with the time it was last shown. A refresh updates that time for the rows it lists, and ids not shown for 90 days are dropped.

## A closed prompt reads overlapping subagents in full

- **Scope:** prompts without snapshots that overlap subagents.
- **Symptom:** a subagent that ran during a prompt has all its edit payloads read for that prompt, and read again for every other prompt it overlaps.
- **Cause:** the scan keeps the byte ranges of edits but not their times, so `closedPrompt` in `src/model/rebuild.ts` can filter them by time only after reading them.
- **Fix:** keep each edit's time during the scan, by byte search as for hooked calls, so that the ranges can be selected before they are read.

## A cold start hashes every replayed state

- **Scope:** prompts without snapshots, on the first refresh after VS Code starts.
- **Symptom:** each state of each recorded edit costs one git process. About 200 edits took about one second. Much longer histories have not been measured.
- **Cause:** the blob caches live in memory only.
- **Accepted:** covered prompts skip the replay. Measure long histories before adding a persistent cache.

## Snapshot stores grow while their session exists

- **Scope:** sessions with snapshot hooks.
- **Symptom:** a command that writes large files outside `.gitignore` makes every later snapshot hash them, and the store keeps each version until the session's transcript is deleted.
- **Cause:** a snapshot is `git add -A` of the whole worktree. The hook's timeout bounds the time, but nothing bounds the size.
- **Accepted:** the design ([Design] Prompt steps from hook snapshots) lists it as a limit. A size cap would make the prompts of a large session fall back to the replay.
