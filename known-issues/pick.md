# Known issues: pick

- **Short race between reading and writing the index.** A pick reads the index, prepares every entry and then writes them with one `git update-index --index-info`. If something else stages the same path in those few milliseconds, the pick overwrites that entry. The write itself is atomic.
- **Executable bit of new files from Claude.** A file Claude created is staged with mode `100644`. Untracked local files keep their executable bit.
- **Symlinks in Local changes are not listed.** Hashing a link would stage its target's content instead of the link.
- **Requires Git 2.43 or newer** (`git merge-file --object-id`). With an older git, picks that need a merge fail with an error in the output channel.
- **A working file that vanishes between refresh and pick** is reported as a conflict, not as a missing file.
