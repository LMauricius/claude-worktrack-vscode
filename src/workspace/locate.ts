import * as path from "path";
import * as g from "../git/git";
import type { Worktree } from "../types";
import { native, samePath } from "../util/paths";

/**
 * Where the view's work lives (design: One view of the workspace): the repositories of the discovered roots, every
 * worktree of each, and the home worktree of each repository. Free of vscode, so it runs in tests.
 */

export interface Layout {
    /** Every worktree of every repository: home worktrees first, in root order, then the others per repository. */
    worktrees: Worktree[];
    /** Repository (common dir) → its home worktree. */
    homes: Map<string, Worktree>;
    /** Workspace folders: sessions started in them count, even outside any worktree. */
    folders: string[];
    /** Changes whenever the worktree paths or the homes change: watchers, repository lists and pruning follow it. */
    key: string;
}

/**
 * Top and common dir of the repository holding `dir`, or undefined outside one. One process for both: rev-parse
 * prints them in the order asked. The common dir may be relative to `dir`.
 */
async function repoOf(dir: string): Promise<{ top: string; common: string } | undefined> {
    const r = await g.git(dir, ["rev-parse", "--show-toplevel", "--git-common-dir"], { ok: [0, 128] }).catch(() => undefined);
    const [top, common] = r && !r.code ? r.out.toString().split("\n") : [];
    return top && common ? { top: native(top), common: path.resolve(dir, common) } : undefined;
}

const UNBORN = /^0+$/;

/**
 * Resolve each root to its repository and list the repositories' worktrees. The first root of a repository names its
 * home worktree; a later root of the same repository (another worktree of it) is linked. A repository whose home has
 * no commit yet is left out: nothing can be measured against it.
 */
export async function locate(roots: string[], folders: string[]): Promise<Layout> {
    const found = await Promise.all(roots.map(repoOf));
    const homes = new Map<string, string>(); // common → home top
    found.forEach(f => { if (f && !homes.has(f.common)) homes.set(f.common, f.top); });
    const lists = await Promise.all([...homes].map(async ([common, top]) => ({ common, top, list: await g.listWorktrees(top) })));
    const worktrees: Worktree[] = [], others: Worktree[] = [], byRepo = new Map<string, Worktree>();
    for (const { common, top, list } of lists) {
        const home = list.find(w => samePath(w.path, top));
        if (!home || UNBORN.test(home.head)) continue;
        for (const w of list) {
            if (UNBORN.test(w.head)) continue;
            const wt: Worktree = { ...w, repo: common, home: w === home };
            (wt.home ? worktrees : others).push(wt);
            if (wt.home) byRepo.set(common, wt);
        }
    }
    worktrees.push(...others);
    return { worktrees, homes: byRepo, folders, key: worktrees.map(w => `${w.path}\0${w.home ? 1 : 0}`).join("\0\0") };
}
