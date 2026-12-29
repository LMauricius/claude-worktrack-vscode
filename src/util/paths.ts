import { todo } from "./todo";

/**
 * Resolve `rel` under `root` and reject anything that escapes it (`..`, absolute paths, symlinks out).
 * Why: state references travel in URIs that any extension can construct; reads must stay inside
 * the transcript and checkpoint directories (pitfalls: confine URI paths).
 */
export function confine(root: string, rel: string): string {
    // 1. Reject absolute `rel` and NUL bytes.
    // 2. path.resolve(root, rel); require the result to start with root + sep.
    // 3. realpath both and repeat the check (symlink escape).
    return todo("confine");
}
