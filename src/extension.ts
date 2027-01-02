import * as path from "path";
import * as vscode from "vscode";
import { placeScript } from "./hooks/install";
import { publishRoots, pruneLists, withdrawRoots } from "./hooks/repos";
import { pruneStores } from "./hooks/retention";
import { claudeHome } from "./records/locate";
import { Store } from "./state/store";
import type { Mark, RowId } from "./types";
import { within } from "./util/paths";
import { offerHooks, registerCommands } from "./view/commands";
import { BlobContent, SCHEME } from "./view/content";
import { MarkDecorations } from "./view/marks";
import { WorkTree } from "./view/tree";
import { collect } from "./workspace/collect";
import { discover, onDiscoveryChange } from "./workspace/discover";
import { locate, type Layout } from "./workspace/locate";

/**
 * Entry point: wiring and the refresh loop (design: One view of the workspace).
 * Any watched change → debounce → one serialized refresh: locate (repositories and worktrees) → collect (rows and
 * marks) → render (tree, decorations, content provider).
 */

/**
 * Paths inside a git dir that matter: HEAD, each index, refs, and the snapshot log of each session. Everything else
 * there (objects, logs, locks) is noise, including the loose objects this extension writes itself, which would
 * otherwise trigger refresh after refresh.
 */
const GIT_STATE = /^(?:worktrees[\\/][^\\/]+[\\/])?(?:index|HEAD)$|^refs[\\/]|^packed-refs$|^worktrack[\\/][^\\/]+[\\/]log$/;

/** Daily chores: pruning snapshot stores and stale repository lists, and rewriting this window's list. */
const DAY = 24 * 3600 * 1000;

export function activate(ctx: vscode.ExtensionContext): void {
    const out = vscode.window.createOutputChannel("Claude Worktrack");
    const store = new Store(ctx.workspaceState);
    const tree = new WorkTree(), marks = new MarkDecorations(), content = new BlobContent();
    const view = vscode.window.createTreeView("worktrack.work", { treeDataProvider: tree });
    ctx.subscriptions.push(out, view,
        vscode.window.registerFileDecorationProvider(marks),
        vscode.workspace.registerTextDocumentContentProvider(SCHEME, content));

    let layout: Layout | undefined, commons: string[] = [], chores = 0;
    let shown = new Map<RowId, Mark>(); // marks of the last render; a group pick skips the leaves they strike
    const log = (m: string) => out.appendLine(`[${new Date().toISOString()}] ${m}`);
    const fail = (what: string) => (e: unknown) => log(`${what}: ${e instanceof Error ? e.message : String(e)}`);
    const storage = ctx.globalStorageUri.fsPath, windowId = vscode.env.sessionId;
    ctx.subscriptions.push({ dispose: () => { try { withdrawRoots(storage, windowId); } catch { /* the list stays until pruned */ } } });

    // --- Watchers: one per watched root, replaced when the layout changes ---

    const watchers = new Map<string, vscode.Disposable>();
    const watch = (roots: [string, string][]) => {
        const want = new Set(roots.map(([dir, glob]) => `${dir}\0${glob}`));
        for (const [k, w] of watchers) if (!want.has(k)) { w.dispose(); watchers.delete(k); }
        for (const k of want) {
            if (watchers.has(k)) continue;
            const [dir, glob] = k.split("\0") as [string, string];
            const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), glob));
            const on = (u: vscode.Uri) => {
                const common = commons.find(c => within(c, u.fsPath));
                if (!common || GIT_STATE.test(path.relative(common, u.fsPath))) schedule();
            };
            w.onDidChange(on); w.onDidCreate(on); w.onDidDelete(on);
            watchers.set(k, w);
        }
    };
    ctx.subscriptions.push({ dispose: () => watchers.forEach(w => w.dispose()) });

    // --- Locate: watchers, the hook's repository list and the chores follow the layout ---

    async function located(): Promise<Layout> {
        const { roots, folders } = await discover();
        const next = await locate(roots, folders);
        const changed = next.key !== layout?.key;
        layout = next;
        if (!changed && Date.now() - chores < DAY) return next;
        commons = [...new Set(next.worktrees.map(w => w.repo))];
        const projects = path.join(claudeHome(), "projects");
        // Transcript dirs are named after the mangled cwd (see records/locate); watch only those of this workspace.
        const mangled = [...next.worktrees.map(w => w.path), ...folders].map(p => p.replace(/[^A-Za-z0-9]/g, "-"));
        watch([
            ...next.worktrees.map(w => [w.path, "**"] as [string, string]),
            ...mangled.flatMap(m => [[projects, `${m}/**/*.jsonl`], [projects, `${m}-*/**/*.jsonl`]] as [string, string][]),
            ...commons.map(c => [c, "**"] as [string, string]), [path.join(claudeHome(), "sessions"), "*.json"],
        ]);
        publishRoots(storage, windowId, [...next.homes.values()].map(h => h.path)).catch(fail("repository list not written"));
        // Chores in the background: pruning lists every project folder.
        if (Date.now() - chores >= DAY) {
            chores = Date.now();
            for (const c of commons) pruneStores(c, projects)
                .then(ids => ids.length && log(`deleted the snapshots of ${ids.length} sessions without transcripts in ${c}`))
                .catch(fail("snapshot cleanup failed"));
            pruneLists(storage).then(n => n && log(`deleted ${n} stale repository lists`)).catch(fail("list cleanup failed"));
        }
        return next;
    }

    // --- Refresh: serialized, so a burst of events runs at most one refresh after the current one ---

    async function rebuild(): Promise<void> {
        const at = await located();
        if (!at.homes.size) {
            tree.update([], new Map());
            view.message = "Open a folder that holds a git repository with at least one commit.";
            return;
        }
        const cfg = vscode.workspace.getConfiguration("worktrack");
        const { rows, marks: m } = await collect(at, { mainBranch: cfg.get("mainBranch", ""), hideCommitsInMain: cfg.get("hideCommitsInMain", true) }, store);
        // --- Render ---
        content.worktrees = new Set(at.worktrees.map(w => w.path));
        tree.update(rows, m);
        marks.set(m);
        shown = m;
        view.message = rows.length ? "" : "No unfinished work.";
    }

    let running = false, again = false, timer: NodeJS.Timeout | undefined;
    const refresh = (): void => {
        if (running) { again = true; return; }
        running = true;
        const started = Date.now();
        rebuild()
            .then(() => log(`refreshed in ${Date.now() - started} ms`))
            .catch(e => { log(`refresh failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`); view.message = "Claude Worktrack could not read this repository. Details are in its output."; })
            .finally(() => { running = false; content.refreshed(); if (again) { again = false; refresh(); } });
    };
    // Trailing debounce with a ceiling: each event delays the refresh by 500 ms, but never past 2 s after the first event
    // of a burst. Why: a file written more often than every 500 ms (a log in a worktree) would hold the view still.
    let first = 0;
    const schedule = (): void => {
        const now = Date.now();
        if (timer === undefined) first = now;
        clearTimeout(timer);
        timer = setTimeout(() => { timer = undefined; refresh(); }, Math.max(0, Math.min(500, first + 2000 - now)));
    };
    ctx.subscriptions.push({ dispose: () => clearTimeout(timer) }, onDiscoveryChange(schedule),
        vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration("worktrack")) schedule(); }));

    // The hooks in Claude Code's settings point at this copy, which survives updates of the extension.
    const script = placeScript(ctx.asAbsolutePath(path.join("hooks", "snapshot.sh")), ctx.globalStorageUri.fsPath);
    script.catch(fail("snapshot script not placed"));
    const app = { store, layout: () => layout, marks: () => shown, refresh, log, script: () => script };
    registerCommands(ctx, app);
    offerHooks(app, ctx.globalState).catch(fail("hook offer"));
    refresh();
}

export function deactivate(): void {}
