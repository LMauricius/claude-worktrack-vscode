import { promises as fs } from "fs";
import * as path from "path";
import { SESSION_ID } from "./locate";

/**
 * Snapshot logs that the hooks write (design: Prompt steps from hook snapshots). Read-only, like Claude Code's records.
 * A session's store is `<common>/worktrack/<session>/`; its `log` holds one line per snapshot, in snapshot order.
 */

/**
 * Tools the hooks snapshot. Read-only tools are left out, since they are the most frequent calls; Agent and Task too,
 * since a call spanning a whole subagent would overlap every call of that subagent. The hooks' matcher in Claude
 * Code's settings and the scan of hooked calls both use it, so a call counts as hooked exactly when a hook ran for it.
 */
export const MATCHER = "^(Bash|Edit|Write|MultiEdit|NotebookEdit|mcp__.*)$";
export const HOOKED = new RegExp(MATCHER);

/** One log line: the worktree's tree before (`pre`) or after (`post`) a call. */
export interface Snapshot { at: "pre" | "post"; call: string; tree: string }

/** A log line as the hook writes it. Anything else (a torn or foreign line) is skipped. */
const LINE = /^(pre|post) ([A-Za-z0-9_-]+) ([0-9a-f]{40}|[0-9a-f]{64})$/;

/** The store of a session, or undefined for an id that is no session id (keeps reads inside the store folder). */
export function storeDir(common: string, session: string): string | undefined {
    return SESSION_ID.test(session) ? path.join(common, "worktrack", session) : undefined;
}

/**
 * Log lines from byte `from` on, and where the next read starts. A last line without its newline is left for later,
 * since a hook may still be writing it. A log shorter than `from` was replaced: it is read again from the start, and
 * `reset` says so. A missing log reads as empty.
 */
export async function readSnapshots(common: string, session: string, from: number): Promise<{ snaps: Snapshot[]; next: number; reset: boolean }> {
    const dir = storeDir(common, session);
    const file = dir && path.join(dir, "log");
    const size = file ? (await fs.stat(file).catch(() => undefined))?.size ?? 0 : 0;
    const reset = size < from;
    const start = reset ? 0 : from;
    if (!file || size === start) return { snaps: [], next: start, reset };
    const buf = Buffer.allocUnsafe(size - start);
    const h = await fs.open(file, "r");
    try {
        await h.read(buf, 0, buf.length, start);
    } finally {
        await h.close();
    }
    const end = buf.lastIndexOf(10) + 1; // complete lines only
    const snaps: Snapshot[] = [];
    for (const line of buf.subarray(0, end).toString("latin1").split("\n")) {
        const m = LINE.exec(line);
        if (m) snaps.push({ at: m[1] as "pre" | "post", call: m[2]!, tree: m[3]! });
    }
    return { snaps, next: start + end, reset };
}
