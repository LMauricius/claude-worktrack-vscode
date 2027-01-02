import { promises as fs } from "fs";
import * as path from "path";
import { SESSION_ID } from "../records/locate";

/**
 * Retention of snapshot stores (design: Prompt steps from hook snapshots). A store is only useful next to its session's
 * transcript, so it is deleted once Claude Code has deleted the transcript (Claude Code removes old sessions itself).
 * Only our own `<common>/worktrack/<session>/` folders are ever deleted.
 */

/** A store younger than this may belong to a session whose transcript is not written yet. */
const MIN_AGE = 3600 * 1000;

/**
 * Session ids of every main transcript (`<projects>/<dir>/<session>.jsonl`), or undefined when any project folder is
 * unreadable. Why every folder: a transcript's folder is named after the session's cwd, which may be a removed worktree
 * or a subfolder, so only a full listing proves that a transcript is gone.
 */
async function transcriptSessions(projects: string): Promise<Set<string> | undefined> {
    try {
        const out = new Set<string>();
        for (const d of await fs.readdir(projects, { withFileTypes: true })) {
            if (!d.isDirectory()) continue;
            for (const f of await fs.readdir(path.join(projects, d.name))) if (f.endsWith(".jsonl")) out.add(f.slice(0, -6));
        }
        return out;
    } catch {
        return undefined;
    }
}

/**
 * Delete the stores in `<common>/worktrack` whose session has no transcript in `projects` any more. Returns the deleted
 * session ids. Nothing is deleted when the transcripts cannot be listed or none exist (a wrong or empty Claude Code
 * folder must not look like deleted sessions). A store stays while its lock exists or while it is younger than an hour.
 */
export async function pruneStores(common: string, projects: string): Promise<string[]> {
    const root = path.join(common, "worktrack");
    const stores = (await fs.readdir(root, { withFileTypes: true }).catch(() => [])).filter(d => d.isDirectory() && SESSION_ID.test(d.name));
    if (!stores.length) return [];
    const alive = await transcriptSessions(projects);
    if (!alive?.size) return [];
    const deleted: string[] = [];
    for (const d of stores) {
        if (alive.has(d.name)) continue;
        const dir = path.join(root, d.name);
        // Age: the newest of the folder and its log, since the log is appended without touching the folder.
        const times = await Promise.all(["", "log"].map(f => fs.stat(path.join(dir, f)).then(s => s.mtimeMs, () => 0)));
        if (Date.now() - Math.max(...times) < MIN_AGE) continue;
        if (await fs.stat(path.join(dir, "lock")).then(() => true, () => false)) continue; // a hook is writing
        await fs.rm(dir, { recursive: true, force: true }).then(() => deleted.push(d.name), () => {});
    }
    return deleted;
}
