# Known issues: code structure

Each entry states what goes wrong, why, and what is planned.

## The refresh does everything in one body

- **Scope:** `rebuild` in `src/extension.ts`.
- **Symptom:** one function of about 60 lines finds the repository and the window's worktree, prunes snapshot stores, re-arms the watchers, reads the settings, rebuilds the sessions, clears Staged marks, builds the timeline, computes the marks and updates the view. None of these steps can be tested or reused alone, and every new input (most recently the snapshot stores) grows the same body.
- **Cause:** the refresh grew feature by feature inside `activate`.
- **Fix:** split it into three parts with plain data between them:
  1. `locate`: the repository, the worktrees, the window's worktree and the common git directory. Watchers are re-armed and stores are pruned only when this result changes.
  2. `collect`: from the located repository and the settings, the rows and the marks. No VS Code types, so it runs in tests outside the editor.
  3. `render`: hands the rows and marks to the tree, the decorations and the content provider.
