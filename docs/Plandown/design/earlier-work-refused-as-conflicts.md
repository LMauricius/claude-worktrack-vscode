# [Design] Earlier work refused as conflicts
    done: true

A pick whose change builds on work that is not staged is refused as a conflict for now. The plain mark and the **Stage All** / **Apply Only This** dialog are not implemented yet, because finding the earlier work that a change needs takes more than a small change to the pick engine.

The refusal lists the files and names a safe next step: pick the earlier rows first, or pick the group that holds them.

Implements:
- [Behavior] Picking work that needs earlier work
