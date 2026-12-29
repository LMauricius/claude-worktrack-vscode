# Known issues: view

- **Closed rows are stored per workspace.** The specification shares them between all windows of the repository. A window on another worktree has its own closed rows.
- **Old, unproven steps stay listed.** A step whose result was committed only after further edits is never proven finished. It is marked Possibly merged only when the commit holds the change by a clean reverse merge. `git merge-file` treats edits on adjacent lines as conflicting, so a commit that also edited the lines next to the step's change does not count, and the step shows as Conflicts until it is closed.
- **Refresh frequency while Claude works.** Every transcript write schedules a refresh (debounced by 500 ms). A refresh takes tens of milliseconds on the repositories tried so far; very large repositories have not been measured.
- **Not tried inside VS Code yet.** The data layer, the pick engine and the marks were run against real transcripts and repositories outside the editor. The tree, decorations, menus, dialogs, diff documents, watchers and the commit message box have not been exercised in VS Code.
