# Known issues: pick

- **Short race between reading and writing the index.** A pick reads the index, prepares every entry and then writes them with one `git update-index --index-info`. If something else stages the same path in those few milliseconds, the pick overwrites that entry. The write itself is atomic.
- **Executable bit of new files from Claude.** A file Claude created is staged with mode `100644`. Untracked local files keep their executable bit.
- **Symlinks in Local changes are not listed.** Hashing a link would stage its target's content instead of the link.
- **Requires Git 2.43 or newer** (`git merge-file --object-id`). With an older git, picks that need a merge fail with an error in the output channel.
- **A working file that vanishes between refresh and pick** is reported as a conflict, not as a missing file.
- **Mode changes are never staged.** An existing index entry keeps its mode. A commit or a local change that only changes the executable bit is listed with an empty diff, its pick writes nothing, and a type change between a file and a symbolic link would be staged with the old mode.
- **Reverting Claude's work by hand is not a local change.** Local changes are searched only among the files that differ from `HEAD`. When a file is restored to its `HEAD` content, the step stays listed, the revert is not, and a pick of the worktree stages the content that is no longer on disk.
- **Staged marks can be lost by a refresh that overlaps a pick.** The refresh clears the marks when it finds the index empty. A pick that writes the index between that test and the clearing loses its marks; the rows then show Possibly merged.
- **Marks store working files as blobs.** The Possibly merged test stores every changed, tracked working file of a Local changes row (and of a step that ends at the disk) in the object database, once per saved version. These loose objects stay until git prunes them.
- **Pruned objects are still expected.** Blob ids are cached for the lifetime of the window. After `git gc --prune=now`, marks and picks that need such a blob fail until the window is reloaded.
- **Changes inside nested repositories are not listed.** A changed submodule, and the files of a repository or worktree that lies inside the checkout, cannot be staged as blobs of this worktree. Local changes leaves them out.
- **A pick that changes nothing can still be marked Clean when it ends at a working file.** A row whose pick would stage nothing is marked Possibly merged, but the test does not hash working files: a change that ends at the disk always counts as staging something. A Local changes row whose files are already staged by hand is still caught by the file-by-file test.
