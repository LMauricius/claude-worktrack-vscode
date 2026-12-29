import * as vscode from "vscode";
import { todo } from "../util/todo";
import type { Row } from "../types";

/**
 * Command handlers. Pick is the only index writer and always goes planPick → simulate → dialog → commit.
 * Dialogs: needs earlier work (Stage All / Apply Only This), conflicts (Stage as conflicts / Cancel).
 * Refusals name causes and safe next steps; never suggest discarding work.
 */
export function registerCommands(ctx: vscode.ExtensionContext): void {
    // worktrack.pick, close, reopen, show, showClosed, hideClosed, openDiff, openFile
    return todo("registerCommands");
}

export async function pick(row: Row): Promise<void> { return todo("pick"); }
export async function close(row: Row): Promise<void> { return todo("close"); }
export async function reopen(row: Row): Promise<void> { return todo("reopen"); }
export async function show(row: Row): Promise<void> { return todo("show"); }
