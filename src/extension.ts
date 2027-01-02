import * as path from "path";
import * as vscode from "vscode";
import { eolRules, git, indexMatchesHead, listWorktrees, mainBranch, readTree, type Eol } from "./git/git";
import { placeScript } from "./hooks/install";
import { pruneStores } from "./hooks/retention";
import { blobStore } from "./model/blobs";
import { rebuildSession } from "./model/rebuild";
import { buildTimeline } from "./model/timeline";
import { target } from "./pick/engine";
import { busySessions, claudeHome, transcripts } from "./records/locate";
import { Store } from "./state/store";
import { samePath, within } from "./util/paths";
import { offerHooks, registerCommands } from "./view/commands";
import { BlobContent, SCHEME } from "./view/content";
import { computeMarks, MarkDecorations } from "./view/marks";
import { WorkTree } from "./view/tree";

/**
 * Entry point: wiring and the refresh loop.
 * Any watched change → debounce → one serialized rebuild: worktrees → records → timeline → marks → view.
 */

/**
 * Paths inside the git dir that matter: HEAD, each index, refs, and the snapshot log of each session. Everything else
 * there (objects, logs, locks) is noise, including the loose objects this extension writes itself, which would
 * otherwise trigger refresh after refresh.
 */
const GIT_STATE = /^(?:worktrees[\\/][^\\/]+[\\/])?(?:index|HEAD)$|^refs[\\/]|^packed-refs$|^worktrack[\\/][^\\/]+[\\/]log$/;

export function activate(ctx: vscode.ExtensionContext): void {
    const out = vscode.window.createOutputChannel("Claude Worktrack");
    const store = new Store(ctx.workspaceState);
    const tree = new WorkTree(), marks = new MarkDecorations(), content = new BlobContent();
    const view = vscode.window.createTreeView("worktrack.work", { treeDataProvider: tree });
    ctx.subscriptions.push(out, view,
        vscode.window.registerFileDecorationProvider(marks),
        vscode.workspace.registerTextDocumentContentProvider(SCHEME, content));

    let window: string | undefined, common = "", pruned = 0;
    const log = (m: string) => out.appendLine(`[${new Date().toISOString()}] ${m}`);

    // --- Watchers: one per watched root, replaced when the worktree list changes ---

    const watchers = new Map<string, vscode.Disposable>();
    const watch = (roots: [string, string][]) => {
        const want = new Set(roots.map(([dir, glob]) => `${dir}\0${glob}`));
        for (const [k, w] of watchers) if (!want.has(k)) { w.dispose(); watchers.delete(k); }
        for (const k of want) {
            if (watchers.has(k)) continue;
            const [dir, glob] = k.split("\0") as [string, string];
            const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), glob));
            const on = (u: vscode.Uri) => {
                if (!within(common, u.fsPath) || GIT_STATE.test(path.relative(common, u.fsPath))) schedule();
            };
            w.onDidChange(on); w.onDidCreate(on); w.onDidDelete(on);
            watchers.set(k, w);
        }
    };
    ctx.subscriptions.push({ dispose: () => watchers.forEach(w => w.dispose()) });

    // --- Refresh: serialized, so a burst of events runs at most one rebuild after the current one ---

    async function rebuild(): Promise<void> {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) return;
        const top = await git(folder.uri.fsPath, ["rev-parse", "--show-toplevel"], { ok: [0, 128] });
        if (top.code) { view.message = "Open a folder inside a git repository."; return; }
        const worktrees = (await listWorktrees(folder.uri.fsPath)).filter(w => !/^0+$/.test(w.head)); // unborn HEAD: nothing to measure
        const me = worktrees.find(w => samePath(w.path, top.out.toString().trim()));
        if (!me) { view.message = "This worktree has no commit yet."; return; }
        window = me.path;
        common = path.resolve(me.path, (await git(me.path, ["rev-parse", "--git-common-dir"])).out.toString().trim());
        // Transcript dirs are named after the mangled cwd (see records/locate); watch only this repository's.
        const projects = path.join(claudeHome(), "projects");
        // Stores of deleted sessions: checked at most once a day, in the background (it lists every project folder).
        if (Date.now() - pruned > 24 * 3600 * 1000) {
            pruned = Date.now();
            pruneStores(common, projects)
                .then(ids => ids.length && log(`deleted the snapshots of ${ids.length} sessions without transcripts`))
                .catch(e => log(`snapshot cleanup failed: ${e instanceof Error ? e.message : String(e)}`));
        }
        watch([
            ...worktrees.map(w => [w.path, "**"] as [string, string]),
            ...worktrees.flatMap(w => { const m = w.path.replace(/[^A-Za-z0-9]/g, "-"); return [[projects, `${m}/**/*.jsonl`], [projects, `${m}-*/**/*.jsonl`]] as [string, string][]; }),
            [common, "**"], [path.join(claudeHome(), "sessions"), "*.json"],
        ]);

        const cfg = vscode.workspace.getConfiguration("worktrack");
        const [main, busy, files] = await Promise.all([mainBranch(me.path, cfg.get("mainBranch", "")), busySessions(), transcripts(worktrees.map(w => w.path))]);
        const inside = (p: string | undefined) => !!p && worktrees.some(w => within(w.path, p));
        // One index reading per worktree and refresh: the window's comes with the pick target, so marks and hashes agree.
        const t = await target(me.path);
        const eols = new Map<string, Eol>([[me.path, t.eol]]);
        const eol = (wt: string): Eol => { let e = eols.get(wt); if (!e) eols.set(wt, (e = eolRules(wt))); return e; };
        const blobs = blobStore(worktrees, common, eol);
        const sessions = (await Promise.all(files.map(f => rebuildSession(f, busy.has(path.basename(f, ".jsonl")), blobs))))
            .filter(s => inside(s.transcript.cwd) && s.prompts.some(p => p.steps.length)) // the lossy dir name only nominated it
            .map(s => s.prompts)
            .sort((a, b) => Date.parse(a[0]!.time) - Date.parse(b[0]!.time));

        const version = store.stagedVersion(me.path); // before the test: a pick that marks rows after it keeps them
        if (await indexMatchesHead(me.path)) await store.clearStaged(me.path, version);
        const showClosed = store.showClosed;
        const trees = new Map(await Promise.all(worktrees.map(async w => [w.path, await readTree(w.path, w.head)] as const)));
        const rows = await buildTimeline({ worktrees, window: me.path, trees, main, hideCherryPicked: cfg.get("hideCherryPicked", true), sessions, isClosed: store.isClosed, showClosed, eol });
        const m = await computeMarks(rows, t, store.isClosed, store.staged(me.path), trees);
        content.worktrees = new Set(worktrees.map(w => w.path));
        tree.update(rows, m, me.path);
        marks.set(m);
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
    ctx.subscriptions.push({ dispose: () => clearTimeout(timer) },
        vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration("worktrack")) schedule(); }));

    // The hooks in Claude Code's settings point at this copy, which survives updates of the extension.
    const script = placeScript(ctx.asAbsolutePath(path.join("hooks", "snapshot.sh")), ctx.globalStorageUri.fsPath);
    script.catch(e => log(`snapshot script not placed: ${e instanceof Error ? e.message : String(e)}`));
    const app = { store, window: () => window, refresh, log, script: () => script };
    registerCommands(ctx, app);
    offerHooks(app, ctx.globalState).catch(e => log(`hook offer: ${e instanceof Error ? e.message : String(e)}`));
    refresh();
}

export function deactivate(): void {}
