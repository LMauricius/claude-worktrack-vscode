# Known issues: speed and memory

- **Every worktree is watched recursively.** The watchers cover ignored directories as well (dependencies, build output). Any write there schedules a full refresh, and each directory of a worktree outside the workspace may take a watch handle of the operating system.
- **The current prompt's edits are parsed again on every transcript write.** While a session is busy, each refresh reads the payload of every edit since the last checkpoint, and every edit of each active subagent. A payload is about as long as the file it edited, so the cost of a long turn grows with the square of its edits.
- **The first scan opens all transcripts at once.** Each scan is bounded to 4 MiB, but nothing bounds their number. A project with hundreds of large transcripts allocates all buffers and file handles together.
- **Three caches have no limit.** The scan results, the rebuilt sessions (with the full replayed content of each session's last prompt) and the empty blob ids are never emptied, also not when a transcript is deleted. A failed lookup of the empty blob is cached as well.
- **Closed rows are never forgotten.** The stored list keeps the ids of rows that left the list long ago, and it is rewritten as a whole on every close.
- **The Staged marks are written on every refresh** while nothing is staged, although they are already empty.
