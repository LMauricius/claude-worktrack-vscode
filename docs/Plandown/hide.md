# [Feature] Hide
    done: true

The **Hide** command takes a row that you no longer want to see out of the list. Staged and possibly merged rows stay listed until you hide them, like all other unfinished work.

Hide changes the view alone. It touches neither the index nor your files, so a hidden row that is staged stays staged.

Follows:
- [Convention] One command, one behavior
- [Convention] Marks predict the pick

## [Behavior] Rows that can be hidden
    done: true

- A step, a commit, gone work and work outside worktrees can be hidden.
- A session, a prompt or a unit of work can be hidden. This hides every row inside it at that moment. Work that arrives in it later is listed as usual.
- A row that is being edited cannot be hidden, and neither can a group above it.
- **Local changes** rows cannot be hidden.
- A hidden row still counts as earlier work. A pick that builds on it lists it in the dialog.

## [Behavior] Hidden rows
    done: true

- A hidden row stays hidden until you unhide it, also after a restart.
- Finished work leaves the list for good and gone work still expires, whether hidden or not.
- **Show Hidden** is a switch of the view. While it is on, hidden rows are listed in their place with their Hidden mark.
- A hidden row cannot be picked or hidden. **Unhide** lists it again as before.
- A group whose rows are all hidden is shown as hidden itself. Unhiding a group unhides every hidden row inside it.
