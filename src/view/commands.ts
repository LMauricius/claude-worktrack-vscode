import * as path from "path";
import * as vscode from "vscode";
import { GitError } from "../git/git";
import { hookState, installHooks, removeHooks } from "../hooks/install";
import { allLeaves, changeKey, commit, leaves, simulate, target } from "../pick/engine";
import type { Store } from "../state/store";
import type { Row } from "../types";
import { samePath } from "../util/paths";
import { blobUri } from "./content";

/**
 * Command handlers. Pick is the only index writer and always goes leaves → simulate → (refusal) → one write.
 * Refusals name their causes and a safe next step; nothing here ever suggests discarding work.
 */

export interface App {
    store: Store;
    /** The window's worktree, once known. */
    window(): string | undefined;
    refresh(): void;
    log(message: string): void;
    /** Path of the snapshot script in global storage, once it is in place. */
    script(): Promise<string>;
}

// --- Utilities ---

/**
 * Add the picked row's name to the Source Control message box, once.
 * Why: the spec puts the commit subject or row name there after a pick. Uses the built-in git extension's API.
 */
function addToMessage(worktree: string, name: string): void {
    const api = vscode.extensions.getExtension<any>("vscode.git")?.exports?.getAPI?.(1);
    const repo = api?.repositories?.find((r: any) => r.rootUri && samePath(r.rootUri.fsPath, worktree));
    if (!repo) return;
    const value: string = repo.inputBox.value;
    if (!value.split("\n").includes(name)) repo.inputBox.value = value ? `${value}\n${name}` : name;
}

// --- Commands ---

async function pick(app: App, row: Row): Promise<void> {
    const window = app.window();
    if (!window) return;
    const ls = leaves(row, window, app.store.isClosed);
    if (!ls.length) {
        void vscode.window.showInformationMessage(`Nothing to pick in "${row.name}": every row in it is closed or already in this branch.`);
        return;
    }
    try {
        const t = await target(window);
        const prepared = await simulate(t, ls.flatMap(l => l.changes), true);
        if (prepared.outcome.kind === "conflicts") {
            const files = prepared.outcome.files;
            void vscode.window.showWarningMessage(`"${row.name}" conflicts with the staged content in ${files.length} file(s). Nothing was staged.`, {
                modal: true,
                detail: `${files.join("\n")}\n\nThe change may build on earlier work that is not staged yet. Pick the earlier rows first, or pick the group that holds them.`,
            });
            return;
        }
        // Working files are stored once per version, so a key names the blob the write stages. A file that changed
        // since the fold gives another key; its mark is then ignored, which only shows the row's outcome instead.
        const keys = new Map<string, string>();
        for (const l of ls) { const k = await changeKey(t, l); if (k !== undefined) keys.set(l.id, k); }
        if (prepared.writes.length) await commit(t, prepared);
        else void vscode.window.showInformationMessage(`The index already holds "${row.name}".`);
        await app.store.markStaged(window, keys);
        addToMessage(window, row.name);
    } catch (e) {
        app.log(`pick ${row.id}: ${e instanceof Error ? e.message : String(e)}`);
        const busy = e instanceof GitError && e.message.includes("index.lock");
        void vscode.window.showErrorMessage(busy
            ? "Another git process is using the index of this worktree. Nothing was staged; try again when it has finished."
            : `"${row.name}" could not be staged, and the index was left unchanged. Details are in the Claude Worktrack output.`);
    }
    app.refresh();
}

async function openDiff(row: Row, preview: boolean): Promise<void> {
    const c = row.changes[0]!;
    const left = blobUri(row.worktree, c.before, c.path);
    const right = c.disk ? vscode.Uri.file(c.disk) : blobUri(row.worktree, c.after, c.path);
    await vscode.commands.executeCommand("vscode.diff", left, right, `${path.posix.basename(c.path)} (Claude Worktrack)`, { preview });
}

/**
 * Install or remove the snapshot hooks (behavior: Snapshot hooks). Installing asks first, since it is the one write to
 * Claude Code's files (convention: Read-only records). `ask` false: the user already chose to update hooks they had
 * installed before.
 */
async function hooks(app: App, install: boolean, ask = true): Promise<void> {
    try {
        const script = await app.script();
        const state = await hookState(script);
        if (!install) {
            if (state === "absent") { void vscode.window.showInformationMessage("Claude Code's settings hold no snapshot hooks."); return; }
            await removeHooks();
            void vscode.window.showInformationMessage("The snapshot hooks were removed. The snapshots taken so far are kept until their sessions are deleted.");
            return;
        }
        if (state === "installed") { void vscode.window.showInformationMessage("The snapshot hooks are already installed."); return; }
        const choice = !ask || await vscode.window.showInformationMessage("Install snapshot hooks in Claude Code?", {
            modal: true,
            detail: "Claude Code will take a snapshot of the session's worktree before and after every shell command, file edit and MCP call, "
                + "so that each step shows exactly what it changed. The hooks never block or change a call.\n\n"
                + "The snapshots hold tracked and untracked files (not ignored ones). They are kept in the repository's git directory, "
                + "in the folder \"worktrack\", and deleted once their session is gone. They create no commits, branches or refs.\n\n"
                + "The hooks are added to Claude Code's user settings; every other setting stays. Running sessions use them after a restart, "
                + "or after a review in Claude Code's /hooks menu.",
        }, state === "outdated" ? "Update" : "Install");
        if (!choice) return;
        await installHooks(script);
        void vscode.window.showInformationMessage("The snapshot hooks are installed. Restart running Claude Code sessions to use them.");
    } catch (e) {
        app.log(`hooks: ${e instanceof Error ? e.message : String(e)}`);
        void vscode.window.showErrorMessage(`Claude Code's settings were left unchanged: ${e instanceof SyntaxError ? "settings.json is not valid JSON." : e instanceof Error ? e.message : String(e)}`);
    }
}

/** Least time between two offers of the hooks (ms). */
const OFFER_EVERY = 24 * 3600 * 1000;

/**
 * Offer the hooks when the extension starts (behavior: Snapshot hooks): an update when ours point at another copy of
 * the script, else the install dialog unless it was declined for good. `memento`: global state, shared by all windows.
 * One offer per day across all windows: the first window to start claims it, so a restart with many windows open shows
 * it once. Nothing is written without a click.
 */
export async function offerHooks(app: App, memento: vscode.Memento): Promise<void> {
    const state = await hookState(await app.script());
    if (state === "installed" || (state === "absent" && memento.get("hooksDeclined", false))) return;
    if (Date.now() - memento.get("hooksOffered", 0) < OFFER_EVERY) return;
    await memento.update("hooksOffered", Date.now());
    if (state === "outdated") {
        const choice = await vscode.window.showInformationMessage("Claude Worktrack's snapshot hooks point at an older copy of their script.", "Update");
        if (choice) await hooks(app, true, false);
    } else {
        const choice = await vscode.window.showInformationMessage(
            "Claude Worktrack can show exactly what each step changed, shell commands included, with snapshot hooks in Claude Code.", "Install…", "Don't Ask Again");
        if (choice === "Install…") await hooks(app, true);
        else if (choice) await memento.update("hooksDeclined", true);
    }
}

export function registerCommands(ctx: vscode.ExtensionContext, app: App): void {
    const showClosed = async (on: boolean) => {
        await app.store.setShowClosed(on);
        await vscode.commands.executeCommand("setContext", "worktrack.showClosed", on);
        app.refresh();
    };
    void vscode.commands.executeCommand("setContext", "worktrack.showClosed", app.store.showClosed);
    const commands: Record<string, (...args: any[]) => unknown> = {
        "worktrack.pick": (row: Row) => pick(app, row),
        // Editing rows cannot be closed; a group closes the rows it holds now, later work is listed as usual.
        "worktrack.close": async (row: Row) => { await app.store.close(allLeaves(row)); app.refresh(); },
        "worktrack.reopen": async (row: Row) => { await app.store.reopen(allLeaves(row)); app.refresh(); },
        "worktrack.show": (row: Row) => vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(row.worktree), { forceNewWindow: true }),
        "worktrack.showClosed": () => showClosed(true),
        "worktrack.hideClosed": () => showClosed(false),
        "worktrack.openDiff": (row: Row, preview?: boolean) => openDiff(row, preview === true),
        "worktrack.openFile": (row: Row) => vscode.window.showTextDocument(vscode.Uri.file(path.join(row.worktree, row.changes[0]!.path)))
            .then(undefined, () => vscode.window.showInformationMessage("The file does not exist on disk.")),
        "worktrack.refresh": () => app.refresh(),
        "worktrack.installHooks": () => hooks(app, true),
        "worktrack.removeHooks": () => hooks(app, false),
    };
    for (const [id, fn] of Object.entries(commands)) ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));
}
