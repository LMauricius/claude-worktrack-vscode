import { promises as fs, rmSync } from "fs";
import * as path from "path";

/**
 * Repository lists for the snapshot hook (design: One view of the workspace). Each window writes the home worktrees
 * it shows to `<storage>/repos/<window>.list`, one path per line, next to the hook script. The hook snapshots every
 * listed root that lies inside the session's project dir or holds it. Free of vscode.
 */

/** Lists not rewritten for this long belong to windows that crashed; live windows rewrite theirs daily. */
const MAX_AGE = 7 * 24 * 3600 * 1000;

const dirOf = (storage: string): string => path.join(storage, "repos");

/** The list file of a window. The id is reduced to safe characters, so it never leaves the folder. */
const listOf = (storage: string, window: string): string => path.join(dirOf(storage), `${window.replace(/[^A-Za-z0-9-]/g, "-")}.list`);

/**
 * Write this window's roots (temporary file, then rename: the hook never reads half a list). A path holding a line
 * break could not be read back, so it is left out.
 */
export async function publishRoots(storage: string, window: string, roots: string[]): Promise<void> {
    const file = listOf(storage, window), tmp = `${file}.tmp`;
    await fs.mkdir(dirOf(storage), { recursive: true });
    await fs.writeFile(tmp, roots.filter(r => !/[\r\n]/.test(r)).map(r => r + "\n").join(""));
    await fs.rename(tmp, file);
}

/** Delete this window's list. Synchronous: it runs while the window closes, when nothing awaits a promise. */
export function withdrawRoots(storage: string, window: string): void {
    rmSync(listOf(storage, window), { force: true });
}

/** Delete the lists of windows that no longer rewrite theirs (see MAX_AGE). Returns how many. */
export async function pruneLists(storage: string): Promise<number> {
    const dir = dirOf(storage);
    let n = 0;
    for (const f of await fs.readdir(dir).catch(() => [] as string[])) {
        if (!f.endsWith(".list")) continue;
        const st = await fs.stat(path.join(dir, f)).catch(() => undefined);
        if (st && Date.now() - st.mtimeMs > MAX_AGE) await fs.rm(path.join(dir, f), { force: true }).then(() => n++, () => {});
    }
    return n;
}
