import * as path from "path";
import * as vscode from "vscode";
import { IndexBusy } from "../git/git";
import { hookState, installHooks, removeHooks } from "../hooks/install";
import { allLeaves, byTarget, changeKey, commit, judge, leaves, simulateAll, targets, type Plan } from "../pick/engine";
import { taken } from "../pick/marks";
import type { Store } from "../state/store";
import type { Mark, Row, RowId } from "../types";
import { samePath } from "../util/paths";
import type { Layout } from "../workspace/locate";
import { blobUri } from "./content";

/**
 * Command handlers. Pick is the only index writer and always goes leaves → judge → (dialog or refusal) → one write.
 * Refusals name their causes and a safe next step; nothing here ever suggests discarding work.
 */

export interface App {
    store: Store;
    /** The repositories and worktrees of the view, once known. */
    layout(): Layout | undefined;
    /** The marks the view shows, from the last refresh. */
    marks(): Map<RowId, Mark>;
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

/** Names of rows for a dialog, one bullet each: the first ones, then how many more. Why: a long chain must not fill the screen. */
function listNames(rows: Row[], max = 10): string {
    const names = rows.slice(0, max).map(r => `• ${r.name}`);
    if (rows.length > max) names.push(`…and ${rows.length - max} more`);
    return names.join("\n");
}

/** Refusal of a true conflict (behavior: Picking work that conflicts). Nothing was staged. */
function refuseConflict(row: Row, conflicts: string[]): void {
    const files = conflicts.map(f => vscode.workspace.asRelativePath(f));
    void vscode.window.showWarningMessage(`"${row.name}" conflicts with the staged content in ${files.length} file(s). Nothing was staged.`, {
        modal: true,
        detail: `${files.join("\n")}\n\nThe change was made on content that neither the index nor any earlier row holds, so including earlier work would not help. Stage this change by hand.`,
    });
}

// --- Commands ---

async function pick(app: App, row: Row): Promise<void> {
    const layout = app.layout();
    if (!layout) return;
    const ls = leaves(row, taken(app.marks(), app.store.isClosed));
    if (!ls.length) {
        void vscode.window.showInformationMessage(`Nothing to pick in "${row.name}": every row in it is staged or closed.`);
        return;
    }
    try {
        let ts = await targets(layout);
        const v = await judge(ts, ls, app.store.isClosed, true);
        if (v.kind === "conflicts") { refuseConflict(row, v.files); return; }
        let plan: Plan = v.plan, picked = ls;
        if (v.kind === "needs") {
            const choice = await vscode.window.showInformationMessage(`"${row.name}" was made on ${v.earlier.length} earlier row(s) that are not staged.`, {
                modal: true,
                detail: `${listNames(v.earlier)}\n\nIt conflicts without them. Include earlier work stages them together with it.`,
            }, "Include earlier work");
            if (choice !== "Include earlier work") return;
            // The indexes may have changed while the dialog was open: read them again and fold the same rows.
            // Earlier rows first: a stable sort keeps them ahead of picked rows that share their fold position.
            picked = [...v.earlier, ...ls].sort((a, b) => a.order - b.order);
            ts = await targets(layout);
            plan = await simulateAll(ts, picked.flatMap(l => l.changes), true);
            if (plan.outcome.kind === "conflicts") { refuseConflict(row, plan.outcome.files); return; }
        }
        // Working files are stored once per version, so a key names the blob the write stages. A file that changed
        // since the fold gives another key; its mark is then ignored, which only shows the row's outcome instead.
        // Keys are kept per index: a row of several repositories is Staged while every index holds its part.
        const keys = new Map<string, Map<string, string>>();
        for (const l of picked) for (const [t, list] of byTarget(ts, l.changes)) {
            const k = await changeKey(t, list);
            if (k === undefined) continue;
            if (!keys.has(t.cwd)) keys.set(t.cwd, new Map());
            keys.get(t.cwd)!.set(l.id, k);
        }
        if (plan.parts.some(p => p.prepared.writes.length)) await commit(plan);
        else void vscode.window.showInformationMessage(`The index already holds "${row.name}".`);
        for (const [cwd, k] of keys) await app.store.markStaged(cwd, k);
        // Earlier rows first, in fold order, each only in the repositories it changes; then the picked row.
        const earlier = picked.filter(l => !ls.includes(l));
        for (const p of plan.parts) {
            for (const l of earlier) if (byTarget(ts, l.changes).has(p.t)) addToMessage(p.t.cwd, l.name);
            addToMessage(p.t.cwd, row.name);
        }
    } catch (e) {
        app.log(`pick ${row.id}: ${e instanceof Error ? e.message : String(e)}`);
        void vscode.window.showErrorMessage(e instanceof IndexBusy
            ? `Another git process is using the index of ${path.basename(e.worktree)}. Nothing was staged; try again when it has finished.`
            : `"${row.name}" could not be staged, and every index was left unchanged. Details are in the Claude Worktrack output.`);
    }
    app.refresh();
}

async function openDiff(row: Row, preview: boolean): Promise<void> {
    const c = row.changes[0]!;
    const left = blobUri(c.worktree, c.before, c.path);
    const right = c.disk ? vscode.Uri.file(c.disk) : blobUri(c.worktree, c.after, c.path);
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
            detail: "Claude Code will take a snapshot of the session's repositories before and after every shell command, file edit and MCP call, "
                + "so that each step shows exactly what it changed. The hooks never block or change a call.\n\n"
                + "The snapshots hold tracked and untracked files (not ignored ones). They are kept in each repository's git directory, "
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
        "worktrack.show": (row: Row) => row.worktree && vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(row.worktree), { forceNewWindow: true }),
        "worktrack.showClosed": () => showClosed(true),
        "worktrack.hideClosed": () => showClosed(false),
        "worktrack.openDiff": (row: Row, preview?: boolean) => openDiff(row, preview === true),
        "worktrack.openFile": (row: Row) => vscode.window.showTextDocument(vscode.Uri.file(path.join(row.changes[0]!.worktree, row.changes[0]!.path)))
            .then(undefined, () => vscode.window.showInformationMessage("The file does not exist on disk.")),
        "worktrack.refresh": () => app.refresh(),
        "worktrack.installHooks": () => hooks(app, true),
        "worktrack.removeHooks": () => hooks(app, false),
    };
    for (const [id, fn] of Object.entries(commands)) ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));
}
