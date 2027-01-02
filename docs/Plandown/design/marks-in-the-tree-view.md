# [Design] Marks in the tree view
    done: true

How the marks of [Convention] Marks predict the pick appear in VS Code's tree view, and which parts are still missing.

- The colors are file decorations on the rows. The mark text follows the row name in its description.
- The tree API cannot fade or strike through a row's name. A closed row therefore shows the word "Closed" in its mark text, and nothing more.
- Implemented marks: Clean, Needs earlier work, Conflicts, Editing, Staged, Possibly merged and Closed. Needs earlier work has no color of its own.
- Missing: the Gone mark with its fading (gone work is not detected yet).

Implements:
- [Convention] Marks predict the pick
