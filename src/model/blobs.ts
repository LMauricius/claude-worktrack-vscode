import { createHash } from "crypto";
import * as path from "path";
import * as g from "../git/git";
import type { BlobId, Worktree } from "../types";
import { Lru } from "../util/lru";
import { within } from "../util/paths";

/**
 * Side resolution, injected into rebuild so that rebuild stays free of git (testable) and keeps only blob ids.
 * Every content is hashed as git would stage it at its path (clean filters, EOL), so recorded states compare by id.
 */
export interface Blobs {
    /** Changes whenever ownership may change (the worktree list). Results cached under another key may differ. */
    readonly key: string;
    /** Whether a worktree can stage `abs`. */
    owns(abs: string): boolean;
    /** Blob ids of backup copies, filtered as `abs` (one hash-object per call). undefined: not owned or vanished. */
    backups(abs: string, files: string[]): Promise<(BlobId | undefined)[]>;
    /** Blob id of replayed text, filtered as `abs`. undefined: not owned. */
    text(abs: string, text: string): Promise<BlobId | undefined>;
}

/**
 * Worktree holding an absolute path: the deepest one, since linked worktrees often live inside the main checkout.
 * Why: a session's changes are listed under the worktree of each file, not of the session's cwd.
 */
export function owner(worktrees: Worktree[], abs: string): { wt: Worktree; rel: string } | undefined {
    let best: Worktree | undefined;
    for (const w of worktrees) if (within(w.path, abs) && (!best || w.path.length > best.path.length)) best = w;
    if (!best) return undefined;
    const rel = path.relative(best.path, abs).split(path.sep).join("/");
    return rel === "" || rel.split("/").includes(".git") ? undefined : { wt: best, rel };
}

/** Immutable inputs map to immutable blobs, so these caches never go stale; each is bounded (pitfalls). */
const backupBlobs = new Lru<string, BlobId>(50_000); // worktree + path + hash mode + backup copy → blob
const textBlobs = new Lru<string, BlobId>(20_000); // worktree + path + hash mode + sha1(text) → blob

/** `eol`: hash mode rules of a worktree for this refresh (see g.EolMode). */
export function blobStore(worktrees: Worktree[], eol: (worktree: string) => g.Eol): Blobs {
    return {
        key: worktrees.map(w => w.path).join("\0"),
        owns: abs => owner(worktrees, abs) !== undefined,
        async backups(abs, files) {
            const o = owner(worktrees, abs);
            if (!o) return files.map(() => undefined);
            const mode = await eol(o.wt.path).mode(o.rel);
            const k = (f: string) => `${o.wt.path}\0${o.rel}\0${mode}\0${f}`;
            const todo = [...new Set(files.filter(f => !backupBlobs.get(k(f))))];
            if (todo.length) {
                const ids = await g.hashAs(o.wt.path, o.rel, todo, mode).catch(() => [] as string[]); // a vanished backup fails the call
                todo.forEach((f, i) => ids[i] && backupBlobs.set(k(f), ids[i]!));
            }
            return files.map(f => backupBlobs.get(k(f)));
        },
        async text(abs, text) {
            const o = owner(worktrees, abs);
            if (!o) return undefined;
            const mode = await eol(o.wt.path).mode(o.rel);
            const k = `${o.wt.path}\0${o.rel}\0${mode}\0${createHash("sha1").update(text).digest("hex")}`;
            let id = textBlobs.get(k);
            if (!id) textBlobs.set(k, (id = await g.hashContent(o.wt.path, o.rel, text, mode)));
            return id;
        },
    };
}
