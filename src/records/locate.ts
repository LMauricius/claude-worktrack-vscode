import { createHash } from "crypto";
import { promises as fs } from "fs";
import * as os from "os";
import * as path from "path";

/**
 * Find Claude Code's records for a set of worktrees. Read-only.
 * Formats are undocumented: every probe is lenient and returns nothing on doubt.
 */

/** Claude Code's config dir (`CLAUDE_CONFIG_DIR` overrides `~/.claude`). */
export const claudeHome = (): string => process.env["CLAUDE_CONFIG_DIR"] || path.join(os.homedir(), ".claude");

/** Session ids are UUIDs; anything else in a records path is refused (keeps reads inside the record dirs). */
export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Main transcripts (`<projects>/<mangled cwd>/<session>.jsonl`) of sessions started in or below the worktrees.
 * Claude Code mangles a cwd by turning every non-alphanumeric character into `-`. That is lossy, so a prefix match
 * only nominates a directory; the caller confirms each session by the `cwd` recorded in its transcript.
 */
export async function transcripts(worktrees: string[]): Promise<string[]> {
    const root = path.join(claudeHome(), "projects");
    const prefixes = worktrees.map(w => w.replace(/[^A-Za-z0-9]/g, "-"));
    const dirs = (await fs.readdir(root).catch(() => [] as string[]))
        .filter(d => prefixes.some(p => d === p || d.startsWith(p + "-")));
    const files = await Promise.all(dirs.map(async d =>
        (await fs.readdir(path.join(root, d)).catch(() => [] as string[]))
            .filter(f => f.endsWith(".jsonl") && SESSION_ID.test(f.slice(0, -6)))
            .map(f => path.join(root, d, f))));
    return files.flat();
}

/** Subagent transcripts of a session (`<session dir>/subagents/*.jsonl`). Their edits belong to the session. */
export async function subagentTranscripts(transcript: string): Promise<string[]> {
    const dir = path.join(transcript.slice(0, -6), "subagents");
    return (await fs.readdir(dir).catch(() => [] as string[])).filter(f => f.endsWith(".jsonl")).map(f => path.join(dir, f));
}

/**
 * A subagent's task description, from `<agent>.meta.json` next to its transcript, or undefined.
 * Why: it names the subagent's edits made before its first text.
 */
export async function agentDescription(transcript: string): Promise<string | undefined> {
    try {
        const d = JSON.parse(await fs.readFile(transcript.slice(0, -6) + ".meta.json", "utf8"));
        return typeof d?.description === "string" ? d.description.slice(0, 2000) : undefined;
    } catch {
        return undefined;
    }
}

/** Backup file of a checkpoint, or undefined when the name could escape the checkpoint dir. */
export function backupPath(session: string, name: string): string | undefined {
    return /^[0-9a-f]+@v\d+$/.test(name) ? path.join(claudeHome(), "file-history", session, name) : undefined;
}

/**
 * Newest backup of each file in a session's checkpoint dir, if made at or after `since` (ms), with its mtime as its
 * time (backups are written once). Why: a prompt's checkpoint line lists the files it tracked only once the prompt
 * ends, while the backups exist as soon as a file is first edited. Backups are named
 * `<first 16 hex of sha256(absolute path)>@v<version>`.
 */
export async function latestBackups(session: string, files: string[], since: number): Promise<Map<string, { backup: string; time: string }>> {
    const found = new Map<string, { backup: string; time: string }>();
    if (!files.length) return found;
    const names = await fs.readdir(path.join(claudeHome(), "file-history", session)).catch(() => [] as string[]);
    for (const file of files) {
        const prefix = createHash("sha256").update(file).digest("hex").slice(0, 16) + "@v";
        const version = (n: string) => Number(n.slice(prefix.length));
        const name = names.filter(n => n.startsWith(prefix)).sort((a, b) => version(a) - version(b)).pop();
        const abs = name && backupPath(session, name);
        const st = abs ? await fs.stat(abs).catch(() => undefined) : undefined;
        if (abs && st && st.mtimeMs >= since) found.set(file, { backup: abs, time: new Date(st.mtimeMs).toISOString() });
    }
    return found;
}

/**
 * Ids of sessions that are working right now. Claude Code keeps `sessions/<pid>.json` with a `status` field;
 * a file whose process is gone is stale and ignored.
 */
export async function busySessions(): Promise<Set<string>> {
    const dir = path.join(claudeHome(), "sessions");
    const busy = new Set<string>();
    for (const f of await fs.readdir(dir).catch(() => [] as string[])) {
        if (!/^\d+\.json$/.test(f)) continue;
        try {
            const s = JSON.parse(await fs.readFile(path.join(dir, f), "utf8")) as { pid?: number; sessionId?: string; status?: string };
            if (s.status !== "busy" || typeof s.sessionId !== "string" || typeof s.pid !== "number") continue;
            process.kill(s.pid, 0); // throws when the process is gone
            busy.add(s.sessionId);
        } catch { /* unreadable, torn or stale: not busy */ }
    }
    return busy;
}
