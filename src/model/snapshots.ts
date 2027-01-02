import type { Snapshot } from "../records/snapshots";

/**
 * Intervals between snapshots, and which prompt and call owns each (design: Prompt steps from hook snapshots). Pure:
 * no git, no files. Interval k spans log lines k and k+1.
 */

/** A span between two consecutive snapshots of a session. */
export interface Interval {
    before: string;
    after: string;
    /** Calls open during it. Empty: foreign work (by hand, a background command, another session). */
    calls: string[];
    /** A call without a `post` line was open during it, and the tree changed: nobody knows when that call stopped. */
    unknown: boolean;
}

/** Log lines of one call: its first `pre` line, and its last line of any kind. */
export interface Lines { pre: number | undefined; last: number }

/** A session's log, analyzed once per rebuild. */
export interface Log { snaps: Snapshot[]; spans: Interval[]; lines: Map<string, Lines> }

/**
 * Intervals and line index of a session's log. A call is open from its `pre` line to its `post` line. A call without
 * a `post` line (denied, blocked or interrupted) is open only during the interval right after its `pre` line, unless
 * it is in `running` (calls of a busy session's live prompt): then it stays open to the end of the log. A call that
 * was refused in a busy prompt is therefore credited with what follows until the session is idle again.
 */
export function readLog(snaps: Snapshot[], running: Set<string>): Log {
    // 1. Lines of each call; `post` tells whether a pre line opens its call until a later line.
    const lines = new Map<string, Lines & { post: boolean }>();
    snaps.forEach((s, i) => {
        const l = lines.get(s.call);
        if (!l) lines.set(s.call, { pre: s.at === "pre" ? i : undefined, last: i, post: s.at === "post" });
        else {
            if (s.at === "pre") l.pre ??= i;
            else l.post = true;
            l.last = i;
        }
    });
    // 2. After line i, the open set is the owner set of interval i.
    const spans: Interval[] = [];
    const open = new Set<string>();
    for (let i = 0; i + 1 < snaps.length; i++) {
        const s = snaps[i]!, before = s.tree, after = snaps[i + 1]!.tree;
        if (s.at === "pre") open.add(s.call);
        else open.delete(s.call);
        const brief = s.at === "pre" && !lines.get(s.call)!.post && !running.has(s.call);
        spans.push({ before, after, calls: [...open], unknown: brief && before !== after });
        if (brief) open.delete(s.call);
    }
    return { snaps, spans, lines };
}

/** Where a prompt's calls sit in the log: its span of intervals and the interval that closes it. */
export interface PromptSpan {
    /** Intervals first..last-1 lie between the prompt's first and last log line. */
    first: number;
    last: number;
    /** Interval `last` (to the next line) closes the prompt: that line belongs to the next prompt. */
    closing: boolean;
}

/**
 * A prompt's span, or undefined when the prompt is not covered:
 * - it has no hooked call with a log line, or one of its hooked calls has no `pre` line;
 * - an interval of its span is `unknown`, or is owned by a call of another prompt (a late subagent of an earlier one).
 * `calls`: the hooked calls of the prompt (main and subagent transcripts). `next`: those of the next prompt, if any.
 * `live`: the prompt is running, so its calls without any line yet are pending (the hook is still writing) and skipped.
 */
export function promptSpan(log: Log, calls: Set<string>, next: Set<string> | undefined, live: boolean): PromptSpan | undefined {
    // Bounds: the first pre line and the last line of the prompt's calls.
    let first = Infinity, last = -1;
    for (const c of calls) {
        const l = log.lines.get(c);
        if (!l && live) continue;
        if (l?.pre === undefined) return undefined;
        first = Math.min(first, l.pre);
        last = Math.max(last, l.last);
    }
    if (last < 0) return undefined;
    // Inside the span, every owner is a call of this prompt, and no call without a post line changed anything.
    for (let k = first; k < last; k++) {
        const s = log.spans[k]!;
        if (s.unknown || s.calls.some(c => !calls.has(c))) return undefined;
    }
    // Interval `last` starts at a line of this prompt, so only its own call without a post line can make it unknown.
    const end = log.spans[last];
    if (end?.unknown) return undefined;
    const closing = !!end && !!next?.has(log.snaps[last + 1]!.call) && end.calls.every(c => calls.has(c));
    return { first, last, closing };
}
