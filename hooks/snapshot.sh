#!/bin/sh
# Snapshot the session's worktree before or after a tool call (design: Prompt steps from hook snapshots).
# Usage: snapshot.sh pre|post, with Claude Code's hook JSON on stdin.
# Never fails and never prints: a hook's exit code and output could change the call. Every exit is `exit 0`.

exec >/dev/null 2>&1
case $1 in pre|post) at=$1 ;; *) exit 0 ;; esac

# --- 1. Input ---
# Quotes inside JSON strings are escaped, so these patterns only match the structure. session_id is a top-level key
# that comes before tool_input, tool_use_id one that comes after it: the first and the last match are taken, so that a
# key of the same name inside tool_input is never read. A newline marks the first match (a raw one never occurs in
# JSON), since sed's `.*` is greedy. Both values are checked before they become part of a path.
json=$(cat)
sid=$(printf '%s\n' "$json" | sed -n 's/"session_id" *: *"/\
/;s/^.*\n\([0-9a-f-]*\)".*$/\1/p' | sed -n 1p)
call=$(printf '%s\n' "$json" | sed -n 's/^.*"tool_use_id" *: *"\([A-Za-z0-9_-]*\)".*$/\1/p' | sed -n '$p')
case $sid in [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-????-????-????-????????????) ;; *) exit 0 ;; esac
case $sid in *[!0-9a-f-]*) exit 0 ;; esac
case $call in '' | *[!A-Za-z0-9_-]*) exit 0 ;; esac

# --- 2. Roots ---
# The repositories of the project (design: One view of the workspace): the worktree of the project dir, fixed for the
# session (the Bash tool's working directory may move), then every root that an open window lists and that lies inside
# the project dir or holds it. The lists sit next to this script, one path per line. Variables that Claude Code may
# have inherited would point git at another repository, index or object database.
unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_PREFIX
# The project dir with its links resolved, like the paths git prints into the lists.
project=$(cd "$CLAUDE_PROJECT_DIR" && pwd -P) && [ -n "$project" ] || exit 0
lists=$(dirname "$0")/repos
nl='
'

# --- 3. Lock ---
# lock/ serializes the hooks of one session per store, so the log order is the snapshot order. Its holder writes
# lock/pid; a lock whose process is gone (a hook killed by its timeout) is stale. Breaking it takes a second lock,
# lock.break/, and reads the pid again under it: two waiters that saw the same dead holder would otherwise both remove
# the lock, the second one after the first had taken it anew. A lock without pid is being taken right now and counts as
# held, but only for the first second of the wait: its holder was killed before it could write the pid.
# Waits up to 2 seconds (40 rounds of 50 ms; where sleep takes no fraction, it fails and the wait ends early).
alive() {
    pid=
    [ -f "$lock/pid" ] && read -r pid <"$lock/pid"
    if [ -z "$pid" ]; then [ "$n" -lt 20 ]; else kill -0 "$pid"; fi
}
held=
trap '[ -z "$held" ] || rm -rf "$held"; exit 0' EXIT
trap 'exit 0' HUP INT TERM
take() {
    n=0
    until mkdir "$lock"; do
        if ! alive && mkdir "$lock.break"; then
            alive || rm -rf "$lock"
            rmdir "$lock.break"
            continue
        fi
        n=$((n + 1))
        [ "$n" -lt 40 ] && sleep 0.05 || return 1
    done
    held=$lock
    echo $$ >"$lock/pid" || { release; return 1; }
}
release() { rm -rf "$held"; held=; }

# --- 4. Snapshot ---
# One repository: its store, lock, snapshot and log line. A repository already tried by this hook (another root of it)
# is skipped, since its store holds one worktree's trees only. No subshell: the lock's pid must be this process, so
# that a waiter can tell a killed hook. The store's variables are set per git command and never exported, and every
# root is entered by its absolute path, so nothing carries over to the next root.
# The private index is only a stat cache. Seeded from the worktree's own index, `add -A` checks file stats instead of
# hashing every file; an index.lock left by a killed hook is stale, since this hook holds the session lock. Objects go
# to the store, which reads the repository's objects as its alternate, so only new blobs and trees are written.
tried=
snapshot() {
    cd "$1" || return
    top=$(git rev-parse --show-toplevel) && [ -n "$top" ] && cd "$top" || return
    common=$(git rev-parse --git-common-dir) && [ -n "$common" ] || return
    case $common in /* | ?:*) ;; *) common=$top/$common ;; esac
    case "$nl$tried$nl" in *"$nl$common$nl"*) return ;; esac
    tried=$tried$nl$common
    index=$(git rev-parse --git-path index) || return
    store=$common/worktrack/$sid
    mkdir -p "$store/objects" || return
    lock=$store/lock
    take || return
    rm -f "$store/index.lock"
    [ -f "$store/index" ] || cp "$index" "$store/index" || rm -f "$store/index"
    tree=
    GIT_INDEX_FILE="$store/index" GIT_OBJECT_DIRECTORY="$store/objects" GIT_ALTERNATE_OBJECT_DIRECTORIES="$common/objects" git add -A &&
        tree=$(GIT_INDEX_FILE="$store/index" GIT_OBJECT_DIRECTORY="$store/objects" GIT_ALTERNATE_OBJECT_DIRECTORIES="$common/objects" git write-tree)
    # --- 5. Log ---
    # Written under the lock, and only for a snapshot that succeeded.
    case $tree in '' | *[!0-9a-f]*) ;; *) echo "$at $call $tree" >>"$store/log" ;; esac
    release
}

# The project's repository first: it owns the session's cwd, and the extension reads it first.
snapshot "$project"
for f in "$lists"/*.list; do
    [ -f "$f" ] || continue
    while IFS= read -r root; do
        root=${root%/}
        case $root in '' | "$project") continue ;; esac
        case "$root/" in "$project"/*) snapshot "$root" ;; esac
        case "$project/" in "$root"/*) snapshot "$root" ;; esac
    done <"$f"
done
exit 0
