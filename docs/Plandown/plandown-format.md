# [*] Properties of every type
    $meta:
      roles:
        done: done
    done:
      type: boolean
      description: The task's own text is implemented. Subtasks have their own done property.

# [Feature] Something the user can do or see

Follows:
- [Convention] Applies to

# [Behavior] How a feature acts in a given situation

Follows:
- [Convention] Applies to

# [Convention] A rule that holds across features

Follows:
- [Convention] Applies to

# [Design] How a feature, behavior or convention is implemented, and why

Implements:
- [Feature] Implemented by
- [Behavior] Implemented by
- [Convention] Implemented by

# [Idea] A proposal that is not decided yet; done once it is implemented or dropped

Refines:
- [Feature] Refined by
- [Behavior] Refined by
- [Convention] Refined by

# [Bug] Behavior that differs from the specification; done once it is fixed
    $meta:
      color: '#c0392b'

Breaks:
- [Feature] Broken by
- [Behavior] Broken by
- [Convention] Broken by
