import * as path from "path";

/**
 * Absolute path comparisons that hold on every platform.
 * Why: on Windows git prints `C:/x`, Claude Code records `C:\x` and VS Code's fsPath has `c:\x`. String equality and
 * `startsWith` fail across these forms; `path.relative` resolves separators and, on win32, ignores case.
 */

/** Native form of a path that git printed (forward slashes on Windows). */
export const native = (p: string): string => path.resolve(p);

/** Whether `p` is `root` itself or lies below it. */
export function within(root: string, p: string): boolean {
    const r = path.relative(root, p);
    return r === "" || (r !== ".." && !r.startsWith(".." + path.sep) && !path.isAbsolute(r));
}

/** Whether two paths name the same place. */
export const samePath = (a: string, b: string): boolean => path.relative(a, b) === "";
