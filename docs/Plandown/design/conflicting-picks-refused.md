# [Design] Conflicting picks refused
    done: true

A pick that conflicts is refused. The refusal lists the conflicting files and a safe next step, and the index stays unchanged.

Staging the files as merge conflicts (stage 1, 2 and 3 entries) is deferred. Picks never write the working tree, so the working file would lack the conflict markers. Resolving the conflict as usual would then stage the wrong content.

Implements:
- [Behavior] Picking work that conflicts
