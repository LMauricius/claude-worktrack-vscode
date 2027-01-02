import * as vscode from "vscode";
import { within } from "../util/paths";

/**
 * Discovery of the workspace's repositories (design: One view of the workspace), by the built-in git extension, which
 * already finds nested repositories, submodules and a repository around a workspace folder. The only vscode part of
 * the layout: `locate` resolves the roots found here.
 */

// --- Utilities ---

/** The subset of the git extension's API (version 1) used here. Typed loosely: older versions lack `kind`. */
interface GitApi {
    state: "uninitialized" | "initialized";
    onDidChangeState(fn: () => void): vscode.Disposable;
    onDidOpenRepository(fn: () => void): vscode.Disposable;
    onDidCloseRepository(fn: () => void): vscode.Disposable;
    repositories: { rootUri: vscode.Uri; kind?: string }[];
}

/** Least wait for the git extension to finish its first scan; after it, the workspace folders are used. */
const READY_WAIT = 5000;

/**
 * The git extension's API once it has finished its first scan, or undefined when it is disabled, fails or takes
 * longer than READY_WAIT. Why wait: before its scan, it lists no repository, which would look like an empty workspace.
 */
async function gitApi(): Promise<GitApi | undefined> {
    try {
        const ext = vscode.extensions.getExtension<any>("vscode.git");
        const api: GitApi | undefined = (await ext?.activate())?.getAPI?.(1);
        if (!api || api.state === "initialized") return api;
        return await new Promise<GitApi | undefined>(resolve => {
            const timer = setTimeout(() => { sub.dispose(); resolve(undefined); }, READY_WAIT);
            const sub = api.onDidChangeState(() => {
                if (api.state !== "initialized") return;
                clearTimeout(timer);
                sub.dispose();
                resolve(api);
            });
        });
    } catch {
        return undefined;
    }
}

const folderPaths = (): string[] => (vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath).filter(Boolean);

// --- Discovery ---

/**
 * Roots of the repositories the view shows, in workspace folder order, and the workspace folders. From the git
 * extension: roots inside a workspace folder or holding one, without its `worktree` entries (every worktree comes
 * from `git worktree list` anyway, and a detected one must not become a home worktree). Without the git extension, or
 * when it lists none, the workspace folders themselves; `locate` resolves each to the top of its repository.
 */
export async function discover(): Promise<{ roots: string[]; folders: string[] }> {
    const folders = folderPaths();
    const api = await gitApi();
    if (!api) return { roots: folders, folders };
    const rank = (root: string) => {
        const i = folders.findIndex(f => within(f, root) || within(root, f));
        return i < 0 ? Infinity : i;
    };
    const roots = api.repositories
        .filter(r => r.rootUri?.scheme === "file" && r.kind !== "worktree")
        .map(r => r.rootUri.fsPath)
        .filter(r => rank(r) < Infinity)
        // Folder order first; within a folder, the outer repository first (a stable order for the homes).
        .sort((a, b) => rank(a) - rank(b) || a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
    // No root: git may be turned off in the editor (`git.enabled`), which leaves the API without repositories.
    return { roots: roots.length ? roots : folders, folders };
}

/** Call `fire` whenever the git extension opens or closes a repository, or the workspace folders change. */
export function onDiscoveryChange(fire: () => void): vscode.Disposable {
    const subs: vscode.Disposable[] = [vscode.workspace.onDidChangeWorkspaceFolders(fire)];
    let disposed = false;
    void gitApi().then(api => {
        if (api && !disposed) subs.push(api.onDidOpenRepository(fire), api.onDidCloseRepository(fire));
    });
    return { dispose: () => { disposed = true; subs.forEach(s => s.dispose()); } };
}
