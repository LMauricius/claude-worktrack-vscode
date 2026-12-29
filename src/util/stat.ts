import { promises as fs } from "fs";

/**
 * Version key of a working file (path, size, mtime, ctime), or undefined when it is not a regular file.
 * Why: hashing a working file costs a git process; caches keyed by this hash each version once.
 */
export async function statKey(abs: string): Promise<string | undefined> {
    const s = await fs.stat(abs).catch(() => undefined);
    return s?.isFile() ? `${abs}\0${s.size}\0${s.mtimeMs}\0${s.ctimeMs}` : undefined;
}
