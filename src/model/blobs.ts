import { createHash } from "crypto";
import * as path from "path";
import * as g from "../git/git";
import type { BlobId, Worktree } from "../types";
import { Lru } from "../util/lru";
import { within } from "../util/paths";
import { storeDir } from "../records/snapshots";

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
    /**
     * The worktrees whose snapshots a session with recorded `cwd` may take, at most one per repository, each with the
     * session's store and whether that worktree stages a path (a file of a nested worktree is not in its snapshots).
     * Empty for an id that is no session id.
     */
    snapshotted(cwd: string | undefined, session: string): { worktree: string; store: string; holds(abs: string): boolean }[];
    /**
     * Changed files of each tree pair (design: Prompt steps from hook snapshots), as absolute paths, with every blob
     * already copied into the repository. null: absent. Cached by tree pair: trees never change.
     */
    treeChanges(worktree: string, store: string, pairs: [string, string][]): Promise<{ abs: string; from: BlobId | null; to: BlobId | null }[][]>;
    /**
     * A file's state in a snapshot tree, as an anchor for the prompts before (blob copied into the repository, text
     * strict UTF-8). null blob: the tree lacks the file. undefined: no regular file, unreadable or not UTF-8.
     */
    treeAnchor(worktree: string, store: string, tree: string, abs: string): Promise<{ blob: BlobId | null; text: string | null } | undefined>;
    /**
     * A file's state in the HEAD of its worktree, as treeAnchor gives it. Why: a working file edited after a prompt
     * ended is a poor anchor (see Anchor.head in rebuild), and HEAD does not move with edits by hand.
     */
    head(abs: string): Promise<{ blob: BlobId | null; text: string | null } | undefined>;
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
/** Worktree + store + tree pair → changed files, whose blobs are copied already. Trees are immutable. */
const treeDiffs = new Lru<string, { abs: string; from: BlobId | null; to: BlobId | null }[]>(20_000);

/** Strict UTF-8 that keeps a BOM, as rebuild reads files: other encodings must fail. */
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** `eol`: hash mode rules of a worktree for this refresh (see g.EolMode). Stores live in each worktree's repository. */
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
        snapshotted(cwd, session) {
            // The hook snapshots the repository of its project dir first, then the listed roots (home worktrees), and
            // skips a repository it has already snapshotted (design: One view of the workspace). So: the deepest
            // worktree holding cwd (show-toplevel of the project dir names the same one), then the home worktree of
            // every other repository. A store that the hook never wrote reads as an empty log.
            let best: Worktree | undefined;
            for (const w of worktrees) if (cwd && within(w.path, cwd) && (!best || w.path.length > best.path.length)) best = w;
            const out: { worktree: string; store: string; holds(abs: string): boolean }[] = [], seen = new Set<string>();
            for (const w of [...(best ? [best] : []), ...worktrees.filter(x => x.home)]) {
                const store = storeDir(w.repo, session);
                if (!store) return [];
                if (seen.has(w.repo)) continue;
                seen.add(w.repo);
                out.push({ worktree: w.path, store, holds: abs => owner(worktrees, abs)?.wt.path === w.path });
            }
            return out;
        },
        async treeChanges(worktree, store, pairs) {
            const k = ([a, b]: [string, string]) => `${worktree}\0${store}\0${a}\0${b}`;
            const got = new Map<string, { abs: string; from: BlobId | null; to: BlobId | null }[]>();
            const todo = new Map<string, [string, string]>();
            for (const p of pairs) { const hit = treeDiffs.get(k(p)); if (hit) got.set(k(p), hit); else todo.set(k(p), p); }
            if (todo.size) {
                const list = [...todo.values()];
                const diffs = await g.diffTrees(worktree, store, list);
                const ids = new Set(diffs.flat().flatMap(c => [c.from, c.to]).filter((b): b is BlobId => b !== undefined));
                await g.copyObjects(worktree, store, [...ids]); // before caching: a cached pair's blobs are in the repository
                list.forEach((p, i) => {
                    const v = diffs[i]!.map(c => ({ abs: path.join(worktree, c.path), from: c.from ?? null, to: c.to ?? null }));
                    treeDiffs.set(k(p), v);
                    got.set(k(p), v);
                });
            }
            return pairs.map(p => got.get(k(p))!);
        },
        async treeAnchor(worktree, store, tree, abs) {
            const o = owner(worktrees, abs);
            if (o?.wt.path !== worktree) return undefined;
            try {
                const blob = await g.treeBlob(worktree, store, tree, o.rel);
                if (blob === null) return { blob: null, text: null };
                if (blob === undefined) return undefined;
                await g.copyObjects(worktree, store, [blob]);
                return { blob, text: UTF8.decode(await g.readBlob(worktree, blob)) };
            } catch {
                return undefined; // store gone, or not UTF-8
            }
        },
        async head(abs) {
            const o = owner(worktrees, abs);
            if (!o) return undefined;
            try {
                const e = (await g.readTree(o.wt.path, o.wt.head)).get(o.rel);
                if (!e) return { blob: null, text: null };
                if (e.mode === "120000") return undefined; // a link's target is no content (symlinks unsupported)
                return { blob: e.blob, text: UTF8.decode(await g.readBlob(o.wt.path, e.blob)) };
            } catch {
                return undefined; // no commit yet, or not UTF-8
            }
        },
    };
}
