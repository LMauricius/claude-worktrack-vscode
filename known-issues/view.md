# Known issues: view

Each entry states what goes wrong, why, and what is planned. **Accepted** marks a limit with no planned fix, together with the reason.

## Possibly merged is tested file by file

- **Scope:** steps and Local changes rows.
- **Symptom:** a row is marked Possibly merged although no single tree holds its whole change. For example, the index holds one of its files and the home worktree's `HEAD` holds the other. A user who skips the row because of the mark misses part of the work.
- **Cause:** `isMerged` in `src/pick/marks.ts` accepts each file when any of the three trees (its target's index, the target's `HEAD`, the `HEAD` of the file's own worktree) holds it. [Behavior] Possibly merged work requires one of them to hold the whole change.
- **Fix:** test the trees one at a time, per target. The row is Possibly merged when, in every target, one tree holds every file of that target.

## Not tried inside VS Code yet

- **Scope:** the extension as a whole.
- **Symptom:** unknown. The data layer, the pick engine and the marks were run against real transcripts and repositories outside the editor.
- **Cause:** the tree, decorations, menus, dialogs, diff documents, watchers, the hook install dialog and the commit message box have not been exercised in VS Code. Neither have the discovery through the git extension, multi-root workspaces, and the dialogs of a pick across repositories; the layout, the timeline, the marks and a pick across three repositories ran outside the editor. This includes the refresh ceiling of 2 seconds, and the wait of restored diff tabs for the first refresh.
- **Fix:** run the extension in an Extension Development Host and go through every command. Check in particular whether a restored `worktrack-blob:` tab activates the extension. If it does not, add `onFileSystem:worktrack-blob` to `activationEvents`.

## Commits can be marked Possibly merged

- **Scope:** commits of other worktrees.
- **Symptom:** a commit whose change the home worktree's index already holds shows as Possibly merged. [Behavior] Unmerged commits forbids this mark on commits.
- **Cause:** `computeMarks` in `src/pick/marks.ts` gives the mark to any row whose pick would stage nothing (`p.empty`), commits included.
- **Fix:**
  1. A commit row whose pick would stage nothing shows Clean instead of Possibly merged.
  2. [Behavior] Commits that the current branch holds then hides such commits once the branch contains them.

## File order inside a step can change between refreshes

- **Scope:** every step.
- **Symptom:** two refreshes of the same records may list a step's files in different orders.
- **Cause:** a step lists its files in the order in which their chains finished replaying. Chains replay in parallel (`feed` in `src/model/rebuild.ts`).
- **Fix:** sort the files of each step by path in `build`, before the step is returned.

## Slash commands behind a caveat block get the prompt icon

- **Scope:** prompts that start with a `<local-command-caveat>` block.
- **Symptom:** such a slash command shows the prompt icon, although its name is the command.
- **Cause:** `originOf` in `src/model/naming.ts` tests the start of the text with `startsWith`, while `nameFor` finds the command tag anywhere in it.
- **Fix:** `originOf` skips leading `<local-command-caveat>` blocks and whitespace before it tests the tags.

## A row that replaced its group keeps its own icon

- **Scope:** sessions and prompts with a single child.
- **Symptom:** the child shows its own icon. [Convention] Icons of rows that replaced their group, which is not implemented yet, gives it the group's icon.
- **Cause:** `prune` in `src/model/timeline.ts` moves the child up and changes only its name.
- **Fix:** `prune` records the replaced group's kind and origin on the child (for example as `Row.shownAs`). `src/view/tree.ts` takes the icon from it when it is present. With nested replacements, the outermost group wins.

## Hidden rows are stored per workspace

- **Scope:** windows on different worktrees of one repository, and workspaces that share repositories.
- **Symptom:** a row hidden in one window stays listed in a window on another worktree.
- **Cause:** `Store` keeps the hidden rows in the workspace's memento.
- **Decision needed:** the specification does not say whether hidden rows are shared between the windows of a repository. If they should be, the hidden rows move to a file in the common git directory, next to the snapshot stores.

## Old, unproven steps stay listed

- **Scope:** steps whose result was committed only after further edits.
- **Symptom:** such a step is never proven finished. When the commit also edited the lines next to the step's change, the step shows as Conflicts until it is hidden.
- **Cause:** a step is marked Possibly merged only when the commit holds the change by a clean reverse merge. `git merge-file` treats edits on adjacent lines as conflicting.
- **Accepted:** closing the row removes it, and no weaker test would keep the mark honest.

## Step names are Claude's first sentence

- **Scope:** every step.
- **Symptom:** a name sometimes reports a finding (for example "Confirmed: git rejects them…") instead of stating the change's intent.
- **Cause:** a step is named after the first sentence of the text before its edits.
- **Fix:** see [Idea] Richer sources for names (`docs/Plandown/ideas/richer-names.md`).

## Refresh frequency while Claude works

- **Scope:** busy sessions.
- **Symptom:** none measured yet. Every transcript write and every snapshot schedules a refresh. The refresh is debounced by 500 ms and runs at most 2 s after the first write of a burst.
- **Cause:** a refresh took tens of milliseconds on the repositories tried so far. Very large repositories have not been measured.
- **Fix:** measure on a large repository before changing anything.

## Struck-through names are drawn with a combining character

- **Scope:** rows marked Staged, Possibly merged or Hidden.
- **Symptom:** type-to-find in the tree does not match a struck-through name. The stroke may look uneven or broken in some fonts, and copying the name copies the stroke characters too.
- **Cause:** the VS Code tree API has no strikethrough. `strike` in `src/view/tree.ts` appends U+0336 after every character of the label. Screen readers get the plain name through `accessibilityInformation`.
- **Fix:** switch to a native strikethrough once the stable API offers one.
