import * as vscode from "vscode";

/**
 * Entry point. Wiring only, no logic:
 * 1. Find the repo and its worktrees.
 * 2. Create Store (workspaceState), WorkTree, MarkDecorations, BlobContent; register providers and commands.
 * 3. watchRepo → rescan records → rebuild → classify → simulate marks → WorkTree.update.
 */
export function activate(ctx: vscode.ExtensionContext): void {
    void ctx;
}

export function deactivate(): void {}
