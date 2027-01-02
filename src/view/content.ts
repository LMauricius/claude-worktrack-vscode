import * as vscode from "vscode";
import { readBlob } from "../git/git";
import type { BlobId, RepoPath } from "../types";

/**
 * Virtual documents for diff sides: `worktrack-blob:/<blob id or ->/<repo path>?<worktree>`.
 * Keyed by immutable blob ids, so VS Code's URI cache never shows stale content. Any extension can construct such a
 * uri, so the id must be a hex object id and the worktree one of the view's.
 */
export const SCHEME = "worktrack-blob";
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function blobUri(worktree: string, blob: BlobId | undefined, path: RepoPath): vscode.Uri {
    return vscode.Uri.from({ scheme: SCHEME, path: `/${blob ?? "-"}/${path}`, query: worktree });
}

export class BlobContent implements vscode.TextDocumentContentProvider {
    /** Worktree paths of every repository of the view, set on every refresh. */
    worktrees = new Set<string>();
    private settle!: () => void;
    /**
     * Settles after the first refresh, failed or not. Why: VS Code restores diff tabs before that refresh has listed
     * the worktrees, and it does not ask for a refused document again.
     */
    private readonly ready = new Promise<void>(r => (this.settle = r));

    /** Called after every refresh; only the first one matters. */
    refreshed(): void { this.settle(); }

    async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
        const blob = uri.path.split("/")[1] ?? "";
        if (blob === "-") return "";
        await this.ready;
        if (!OBJECT_ID.test(blob) || !this.worktrees.has(uri.query)) throw new Error("Not a Claude Worktrack document.");
        return (await readBlob(uri.query, blob)).toString("utf8");
    }
}
