# Known issues: speed and memory

- **Every worktree is watched recursively.** The watchers cover ignored directories as well (dependencies, build output). Any write there schedules a full refresh, and each directory of a worktree outside the workspace may take a watch handle of the operating system.
- **The first scan opens all transcripts at once.** Each scan is bounded to 4 MiB, but nothing bounds their number. A project with hundreds of large transcripts allocates all buffers and file handles together.
- **Two caches have no limit.** The scan results and the empty blob ids are never emptied, also not when a transcript is deleted. A failed lookup of the empty blob is cached as well.
- **A cold start hashes every replayed state.** Each state of each recorded edit costs one git process on the first refresh after VS Code starts, since the caches live in memory. About 200 edits took about one second; much longer histories have not been measured.
- **A closed prompt reads the edits of overlapping subagents in full.** A subagent that was written during a prompt has all its edit payloads read for that prompt, and again for every other prompt it overlaps.
- **Closed rows are never forgotten.** The stored list keeps the ids of rows that left the list long ago, and it is rewritten as a whole on every close.
- **The Staged marks are written on every refresh** while nothing is staged, although they are already empty.
