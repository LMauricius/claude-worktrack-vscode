# [Idea] Richer sources for names
    done: false

Names in the work view come from the first sentence of a text: the prompt's for sessions and prompts, and Claude's text before the edits for steps. That sentence often states no intent, so the rows read poorly in the tree and as commit subjects. Examples from this project's own records:

| Row | Name today | What is wrong |
|---|---|---|
| Step | "Compiles. Now the watcher, so a log append triggers a refresh" | It opens with a status report. |
| Step | "Now the git functions" | It is a fragment without a verb. |
| Step | "All 603 hooked calls in this project's transcripts…" | It reports a finding instead of the change. |
| Step | "The Plandown MCP server is read-only, so I'm editing…" | It explains a choice instead of naming the change. |
| Prompt | "Only one offer. Then proceed with the work" | It is a reply to a question, not a request. |
| Session | "Is there any mention of tracking bash commands that edit files…" | A question names the whole session. |

The ideas below add better sources. They are not decided yet; each one lists its trade-offs. Most of them keep naming offline, since they only read what Claude Code already records.

A possible order, from the cheapest gain to the largest change:

1. Session titles, command descriptions and cleaned narrations: they only read records that are already scanned.
2. Changed symbols: they need one diff per file.
3. Plans and tasks: already specified in [Convention] Names from plans and tasks.
4. The commit message body: it changes what a pick writes.

Refines:
- [Convention] Names state the intent

## [Idea] Session names from Claude Code's title
    done: false

Claude Code writes a short title for each session into its transcript, as lines of type `ai-title`. This project's transcripts hold 428 such lines. The title already reads like a commit subject:

| Session name today (first prompt) | Claude Code's title |
|---|---|
| "Implement the hook snapshots method for better tracking of file changes, caused by tool calls" | "Hook snapshots for file change tracking" |
| "Is there any mention of tracking bash commands that edit files…" | "Local changes tracking in git" |

A session would take the newest title in its transcript, and fall back to the name of its first prompt that changed files.

Trade-offs:
- The title is written by a model, so it may be vague or change while the session runs. The view would show the newest one.
- The line type is not documented by Claude Code and may change. A session without it keeps today's name.

Refines:
- [Convention] Names state the intent

## [Idea] Follow-up prompts keep the previous name
    done: false

Today, only a few fixed replies ("yes", "proceed", "do it") count as follow-ups and take the previous prompt's name. Longer replies are named after their own first sentence:

- "Only one offer. Then proceed with the work."
- "Yes, run the hooks and add the install dialog before proceeding."

Two variants are possible:

1. A reply that starts with an approval, or that ends by telling Claude to go on, takes the previous name with its own request as a qualifier: "Hook snapshots › Run the hooks and add the install dialog".
2. Such a reply takes the previous name alone, and its text stays in the tooltip.

Trade-offs:
- Detecting replies is guesswork on words; a real new request that starts with "Yes" would lose its own name in variant 2.
- Qualified names grow long in the tree; the tree already shortens names to 80 characters.

Refines:
- [Convention] Names state the intent

## [Idea] Prompt names from Claude's final report
    done: false

At the end of a prompt, Claude usually reports what it did. The report's first sentence often names the change better than the prompt does. For the prompt "Proceed.", the report opened with "Edit 5 is written and works on test data."

A prompt whose own text gives no name (a reply, a bare approval) would take the first sentence of its last text, turned into a request where possible ("Write edit 5").

Trade-offs:
- The report describes the outcome, and it may mention problems ("Tests fail…"), which make poor names.
- Turning past tense into a request is only reliable for simple sentences. Otherwise the sentence is kept as written.

Refines:
- [Convention] Names state the intent

## [Idea] Step names from command descriptions
    done: false

Claude gives most shell commands that change files a short description, written in the imperative. In this project's transcripts, 83 of 579 shell commands carry one:

- "Refactor last-prompt edit collection to use offsets"
- "Fix side typing in rebuild"
- "Simplify last-prompt rebuild; typecheck new modules"
- "Apply consistency fixes across the spec files"

A step whose changes come from described commands would take the description of its first such command, before the text Claude wrote before it.

Trade-offs:
- Descriptions also exist for commands that only test or read ("Validate hunk replay on real checkpoint pairs", "Debug replay mismatches"). Only commands that changed files should count. Snapshot hooks tell this exactly; without them, only commands with a recorded diff count.
- Edits and writes have no description, so steps made only of them keep the other sources.

Refines:
- [Convention] Names state the intent

## [Idea] Cleaned narrations
    done: false

When Claude's text stays the source, a few fixed rules could turn it into a better name:

| Text today | Rule | Name |
|---|---|---|
| "Compiles. Now the watcher, so a log append triggers a refresh." | Skip a leading status sentence; drop "Now". | "Watcher, so a log append triggers a refresh" |
| "Writing `model/snapshots.ts` (pure log analysis) first." | Turn a leading "-ing" verb into the imperative; drop "first". | "Write model/snapshots.ts (pure log analysis)" |
| "Done digging. Updating the existing known-issue entry…" | Both rules. | "Update the existing known-issue entry…" |
| "Now the git functions." | Drop "Now"; a fragment gains the changed file. | "Git functions (git.ts)" |

A status sentence is a short sentence without an object, such as "Compiles.", "Done digging." or "Confirmed: …".

Trade-offs:
- The rules are English only, like the openers that naming already removes.
- A sentence that the rules misread keeps its original form, so no name gets worse than today.

Refines:
- [Convention] Names state the intent

## [Idea] Step names from changed symbols
    done: false

Git shows the enclosing function or heading of each changed part of a file (the hunk header of a diff). A step could name what it changed from these, when no better source exists:

- The step "Now `build`." changed one file; its name would become "rebuild.ts: build".
- A step that changed two functions would become "rebuild.ts: build, segment".

Both sides of every change are already stored as blobs, so the diff needs no files and works offline.

Trade-offs:
- One git call per changed file and step. Results can be cached, since blobs never change.
- Hunk headers depend on git's function patterns, which are rough for some languages. Markdown files would need a pattern for headings.

Refines:
- [Convention] Names state the intent

## [Idea] Unrecorded changes say where they are
    done: false

Every Unrecorded changes row has the same name, so a prompt with several such rows shows them alike. With snapshot hooks, a prompt can hold one row after each step. The name could state the position and the files:

- "Unrecorded changes after Write model/snapshots.ts", for a row that follows a step;
- "Unrecorded changes between prompts", for the row that closes a prompt;
- "Unrecorded changes: plandown-format.md, pick-conflicts.md", with the file names when there are few of them (the prompt "Find undocumented reasons why unnecessary and unexpected conflicts…" opens with such a row).

When the single background command of a prompt takes these changes, its description could name them: "Output of: Start dev server".

Trade-offs:
- Longer names for rows that users usually only glance at.

Refines:
- [Behavior] Unrecorded changes
- [Convention] Names state the intent

## [Idea] Commit message body from the steps
    done: false

After a pick, only the subject goes into the commit message box. A body could list the names of the picked steps, one per line. With command descriptions and cleaned narrations, the list reads like a changelog:

```text
Snapshot hooks for tool-made changes

- Write model/snapshots.ts (pure log analysis)
- rebuild.ts: build, segment
- Watcher, so a log append triggers a refresh
```

Trade-offs:
- Users who write their own bodies must delete the list first. A setting could turn it off.
- Unrecorded changes rows add little to a body and would be left out.

Refines:
- [Behavior] Picked work is marked Staged

## [Idea] Names written by a model
    done: false

An opt-in setting could ask Claude (headless, with a small model) to name each step from its diff and Claude's text. This gives the best names of all sources.

Trade-offs:
- It breaks "Naming works offline" from [Convention] Names state the intent.
- It costs money for every step, and it sends code to the API.
- Names appear late, since they wait for the model.

Refines:
- [Convention] Names state the intent
