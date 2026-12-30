# [Feature] Close
    done: true

The **Close** command hides a row that you no longer want to see. Staged and possibly merged rows stay listed until you close them, like all other unfinished work.

Close changes the view alone. It touches neither the index nor your files, so a closed row that is staged stays staged.

Follows:
- [Convention] One command, one behavior
- [Convention] Marks predict the pick

## [Behavior] Rows that can be closed
    done: true

- A step, a commit, gone work and work outside worktrees can be closed.
- A session, a prompt or a unit of work can be closed. This closes every row inside it at that moment. Work that arrives in it later is listed as usual.
- A row that is being edited cannot be closed, and neither can a group above it.
- **Local changes** and worktree rows cannot be closed.
- A closed row still counts as earlier work. A pick that builds on it lists it in the dialog.

## [Behavior] Closed rows
    done: true

- A closed row stays closed until you reopen it, also after a restart.
- Finished work leaves the list for good and gone work still expires, whether closed or not.
- **Show Closed** is a switch of the view. While it is on, closed rows are listed in their place with their closed mark.
- A closed row cannot be picked or closed. **Reopen** lists it again as before.
- A group whose rows are all closed is shown as closed itself. Reopening a group reopens every closed row inside it.
