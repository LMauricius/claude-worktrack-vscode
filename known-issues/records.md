# Known issues: reconstructing Claude's work

- **Changes between prompts are credited to the earlier prompt.** A step runs from one checkpoint to the next, so a manual edit made between two prompts of a session becomes part of the earlier prompt's step. Recorded edits could split it off (the replay already exists for the last prompt), but that needs the edit payloads of every prompt.
- **Interleaved sessions on one file.** When two sessions edit the same file at the same time, a checkpoint of one can hold the other's edits. Nothing marks such a step yet.
- **Gaps between sessions are not listed.** A manual edit made after session A's last prompt and before session B first touches the file ends up in B's starting state. It is neither in A's step nor in Local changes.
- **Shell edits without a recorded diff.** When a Bash result says its diff is unavailable, files changed by it in the last prompt are not attributed to that prompt. They show up under Local changes.
- **Unlisted checkpoint files are inferred.** Claude Code sometimes never writes a prompt's file list; the files then first appear in the next checkpoint as version v. The state at the prompt's start is taken from backup v-1 when that backup was made during the prompt, or as absent when v is 1 and a Write result of the prompt created the file. Other files of such a prompt show up under Local changes.
- **Prompts without a checkpoint are absorbed.** A prompt that gets no checkpoint (for example one after a prompt that changed nothing) has its edits credited to the previous checkpointed prompt, and nothing says so yet.
- **Current prompt's tracked files are inferred.** Claude Code lists the files a prompt tracked only when the prompt ends. Until then, the backup is found by its file name (`<first 16 hex of sha256(absolute path)>@v<version>`), which was verified on real data but is undocumented.
- **Finished work is proven by any worktree's branch.** The specification limits proving commits to the current branch and the step's own worktree branch. The implementation accepts a commit of any worktree's branch.
- **Files with a newline in their name** break the batched hashing of working files (`git hash-object --stdin-paths` reads one path per line).
- **Non-UTF-8 file names** are decoded as UTF-8 throughout.
