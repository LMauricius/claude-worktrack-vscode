# Pitfalls

This document lists the constraints on any implementation of Claude Worktrack. Each one says what to avoid and why, so that the reason survives when the code around it changes. Nearly all of them come from a mistake that was made at least once in an earlier implementation. Where that is the case, the failure is described below the rule.

The behavior itself is specified in [Plandown](Plandown/). Where a rule is already a convention there, this document names the convention and adds only what the convention does not say.

## Terms

The terms of the specification are defined in the [overview](overview.md#terms). The rules below also use these:

| Term           | Meaning                                                                                     |
|----------------|---------------------------------------------------------------------------------------------|
| Transcript     | Claude Code's log of a session: its prompts, tool calls and their results.                  |
| Checkpoint     | The file backups Claude Code keeps so that it can rewind a session.                         |
| Recorded state | The content of a file at one moment, as rebuilt from a checkpoint or a transcript.          |
| Turn           | One prompt together with everything Claude did in response.                                 |
| Baseline       | The content that a change is measured against.                                              |

## Protecting the user's work

Claude Worktrack touches repositories full of uncommitted work. Losing any of it is the one failure that cannot be repaired, so these rules come before everything else. They stand behind the conventions *Index only* and *All or nothing*.

- **Never write the working tree from a pick.** A pick stages a diff into the index and nothing else. Files on disk are only read as diff sides.
  - An earlier engine merged picks into the working files. It left `<<<<<<< current` blocks in five source files, and the hunks that merged cleanly went in without any notice (obsolete comments, duplicate declarations).
  - Files written by a pick also skipped the smudge and end-of-line filters, so a CRLF checkout received LF files.
- **Never let the working tree decide whether a pick may run.** Unstaged changes are the user's business. In a checkout with much unstaged work, an engine that also updated the working files refused nearly every pick from another worktree, although the index merge alone was clean.
- **Never set an index entry to a recorded state.** A pick stages the change between two states, merged onto what the index holds. It does not stage the state itself.
  - Staging "Local changes" once wrote day-old checkpoint backups into the index. No recorded state equaled `HEAD`, so a whole-file change was put in front of the file's history, and the pick set the index to its result. That reverted an entire commit and did not type-check.
- **Never apply part of a pick.** Prepare every object first, then write the index once. A declined dialog writes nothing.
- **Never suggest a destructive command.** Dialogs, messages and documentation must not recommend discarding changes, checking files out, resetting or cleaning. Any of these can destroy unstaged work, and readers follow such advice without checking.
- **Never revert files that hold someone else's uncommitted work.** Edits made in the same file as unrelated local work cannot be undone by restoring an older version; that loses the local work too. Undo such edits change by change, after showing the user what will happen.
- **Never bind a pick to a click.** Clicks focus, toggle and follow. Everything that writes the index is an explicit command (the context menu, or the **Pick** button shown on hover), behind a dialog where the outcome is not obvious.

## One behavior per command

These rules stand behind the conventions *One command, one behavior* and *Marks predict the pick*.

- **Do not add a second engine for a new kind of row.** Every pick goes through one path. A planner turns the row into per-file changes, one merge step merges them onto the index entries, and one write step writes the index. A new kind of row gets a planner, never its own merge or write logic.
  - Three engines existed at one point (index only for the same worktree, merge with working tree updates for other worktrees and commits, patches for recorded turns). They refused in different situations and showed different dialogs for the same command.
- **Do not let one command mean different things on different rows.** A difference the user can notice is a bug, unless it is specified and unavoidable.
- **Do not compute a mark with other rules than the pick.** A mark is a promise about what the pick will do. It must test the same change, against the same index, as the pick itself.
  - Marks once came from a simulation of staging the rows top down, while a pick applied only the row's own diff. Unmarked rows conflicted.
  - A mark computed against a linked worktree's own index says nothing about picking that row into the window's worktree.
- **Do not special-case an exception silently.** If one command really has to behave differently, decide that explicitly, state it in the specification and in the code, and keep the difference as small as possible.
- **Do not add a silent fallback.** A fallback that changes the meaning of a result (another baseline, another attribution, another engine) must be visible to the user. The whole-file change described above looked like any other row.
- **Do not show a raw git error.** A refusal names its causes and the safe actions the user can take.

## The view

- **Do not let the age of work decide its structure.** The same kind of work appears as the same kind of row, whether it is a minute or a week old. Where the available data forces a difference, show it openly instead of silently switching representations.
- **Do not order rows by a key that a pick changes.** Ranking sessions by their first listed change regrouped the whole view after every pick. Positions must come from something stable, such as a session's first prompt.
- **Do not take a range's first edit as its maker's.** A change between two recorded states holds the edits of every turn in between. Sorting by the first edit gave a new step a day-old time. Use the maker's own first edit.
- **Do not hide work by attributing it to someone else.** A change that cannot be split between turns still belongs to every turn involved. Whatever the view folds or leaves out must remain reachable somewhere, and the reason must be visible.

## Reconstructing Claude's work

File states are rebuilt from Claude Code's checkpoints and transcripts. Their format is undocumented and their coverage is incomplete. Parse leniently, verify against real samples, and degrade by showing less, never by showing something wrong. These rules stand behind the conventions *Never invent content* and *Read-only records*.

- **Do not assume the records are complete.** The following gaps were all found in real data.
  - Only human prompts create checkpoints. Turns started by a task notification have none.
  - Shell commands leave no checkpoint backups. A session that edits only through the shell tracks no files at all.
  - Files change without any record in between (manual edits, restores, stashes, picks).
  - Recorded hunks may be shifted against the recorded states (by 13 and 21 lines in one case), or their context may be missing altogether.
  - An edit result may carry no original content without being a file creation.
  - Older transcripts store paths relative to the session's working directory.
  - A failed tool call still appears in the transcript; its edit never happened.
- **Never guess where a hunk belongs.** When a hunk does not match the recorded state, merge the neighboring changes into one or refuse. Searching for the hunk at another offset is allowed only where the placed patch is shown to the user and is exactly what a pick stages. It is never allowed while rebuilding file states. Hunk lines carry no line terminator, so CRLF files and a missing final newline are mismatches too.
- **Do not use time to decide what a commit contains.** A filter that dropped every turn older than the `HEAD` commit hid uncommitted work after any commit, and it kept committed work listed after an amend or rebase. Compare content.
- **Do not attribute work by a stale checkpoint.** An idle session whose last checkpoint tracked every file once claimed all uncommitted work under its old prompt, while shell-only sessions owned nothing.
- **Do not mistake "fits" for "not applied yet".** A patch whose context still exists may apply a second time. Check whether the content already holds the change before offering it.
- **Do not mistake "not on disk" for "lost".** A file that Claude wrote, rewrote and committed no longer holds its early versions, yet nothing is gone. A change counts as gone only when its reverse is found in the baseline.
- **Do not assume a committed version was ever recorded.** Commits are often made from states that only shell edits produced. A history that starts from an old commit replays work that later commits already hold.

## Performance and safety of the implementation

- **Do not name git content by symbolic references in URIs.** VS Code caches virtual documents by URI, so `HEAD:path` or `:path` keeps showing old content. Use blob ids, which never change.
- **Do not read a path taken from a URI without confining it.** State references travel in URIs, which any extension can construct. Reads stay inside the transcript and checkpoint directories.
- **Do not parse payload lines while scanning.** Transcripts are large, and a result line is about as long as the file it edited. The scan keeps byte ranges, and payloads are read only when a state is needed.
- **Do not let caches grow without bounds.** Every cache needs a size limit and a clear rule for when it is emptied. Caches keyed by disk content gain an entry with every edit.
- **Do not prune shared storage from one window.** Cached states live in workspace storage, which several windows share. A window must never delete what another one still shows.
- **Do not stack mechanisms to patch gaps.** Before adding another layer, fix the root cause or extend the existing structure. An earlier implementation grew three layers this way, each one covering a gap in the layer before.
- **Do not keep dead code after replacing a path.** Remove the old functions, their helpers and their comments in the same change. Leftovers suggest behavior that no longer exists.

## Testing

- **Do not call a change done after testing only the data layer.** Say plainly which parts were not tried inside VS Code (tree, marks, dialogs, menus, content providers).
- **Do not experiment on the real index.** Test picks on a copy of the repository.
- **Do not reuse a test copy that an earlier run changed.** A pick test writes the copy's index, and the next run then measures the wrong baseline. Recreate the copy before every run.
- **Do not test only synthetic cases.** The interesting failures come from real transcripts, with their shell rewrites, interleaved sessions, restores and stashes. Run every change against real data as well.
- **Do not trust a mark without checking the pick.** For every mark the view shows, the corresponding pick must produce the same outcome. Compare both on the same data, row by row.
- **Do not investigate a report before checking the installed build.** An installed package older than the sources reproduced a bug that the sources had already fixed.
- **Do not judge a pick by the index alone.** Compare the working files byte by byte before and after; they must be identical.

## Documentation

- **Do not let the specification, the README and the code disagree.** When behavior changes, the documents change in the same step. Outdated text that describes a removed behavior is a bug.
- **Do not document a difference you could remove instead.** If a paragraph has to explain why two similar rows behave differently, first ask whether they should.

## Working on the project

- **Do not change an agreed design in the middle of implementing it.** When real data shows that the design does not work, stop, show the numbers and agree on the change before writing code.
- **Do not reopen settled decisions.** Read the recorded decisions before designing. Asking again for something already decided wastes the user's time and signals that the earlier answer was ignored.
- **Do not answer a question with a rewrite.** When someone asks why something behaves as it does, explain the cause first. Propose a change only after that, and keep it proportional to the problem.
