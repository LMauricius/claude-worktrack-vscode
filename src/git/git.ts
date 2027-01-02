import { spawn } from "child_process";
import { promises as fs } from "fs";
import * as path from "path";
import type { BlobId, FileChange, RepoPath, Worktree } from "../types";
import { Lru } from "../util/lru";
import { native } from "../util/paths";

/**
 * Thin wrapper over git plumbing. The only module that spawns git.
 * Rule: nothing here writes the working tree, creates commits, branches, stashes or refs.
 * Writes: loose blobs (`hash-object -w`, `merge-file --object-id`, `unpack-objects` of snapshot blobs) and `writeIndexes`.
 */

// --- Process runner ---

/**
 * Every call runs with:
 * - GIT_LITERAL_PATHSPECS: paths are never globs (a file named `*.ts` must not match all files);
 * - GIT_OPTIONAL_LOCKS=0: read commands never refresh and rewrite the index behind the user's back;
 * - no inherited GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE or object directories: they would point every call (and
 *   the index write) at another repository, index or object database than the worktree given as cwd.
 */
const ENV: NodeJS.ProcessEnv = { ...process.env, GIT_LITERAL_PATHSPECS: "1", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" };
for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) delete ENV[k];

/** Failed git call. The message is for logs; commands show their own plain-words refusal instead. */
export class GitError extends Error {}

/** Spawn limit: a refresh can ask for hundreds of hashes and merges at once. */
const MAX_PROCS = 8;
let running = 0;
const waiting: (() => void)[] = [];

/** Run git with argv (no shell). Resolves stdout and the exit code; any code outside `ok` throws GitError. */
export async function git(cwd: string, args: string[], opts: { input?: string | Buffer; ok?: number[]; env?: NodeJS.ProcessEnv } = {}): Promise<{ out: Buffer; code: number }> {
    // A finishing call hands its slot straight to the next waiter, so the limit holds without races.
    if (running < MAX_PROCS) running++;
    else await new Promise<void>(r => waiting.push(r));
    try {
        return await new Promise((resolve, reject) => {
            const p = spawn("git", args, { cwd, env: opts.env ? { ...ENV, ...opts.env } : ENV, stdio: ["pipe", "pipe", "pipe"] });
            const out: Buffer[] = [], err: Buffer[] = [];
            p.stdout.on("data", (b: Buffer) => out.push(b));
            p.stderr.on("data", (b: Buffer) => err.push(b));
            p.on("error", e => reject(new GitError(`git ${args[0]}: ${e.message}`)));
            p.on("close", code => {
                const c = code ?? -1;
                if ((opts.ok ?? [0]).includes(c)) resolve({ out: Buffer.concat(out), code: c });
                else reject(new GitError(`git ${args.join(" ")} (${c}): ${Buffer.concat(err).toString().trim()}`));
            });
            p.stdin.on("error", () => {}); // git may exit before reading all input; the exit code tells.
            p.stdin.end(opts.input ?? "");
        });
    } finally {
        const next = waiting.shift();
        if (next) next();
        else running--;
    }
}

/** Stdout as text without the final newline. */
async function text(cwd: string, args: string[], ok?: number[]): Promise<string> {
    return (await git(cwd, args, ok ? { ok } : {})).out.toString().replace(/\n$/, "");
}

/** Split NUL-terminated output, dropping the empty tail. */
function fields(b: Buffer): string[] {
    const f = b.toString().split("\0");
    f.pop();
    return f;
}

// --- Repository layout ---

/** A worktree as `git worktree list` tells it; the layout adds its repository and whether it is a home worktree. */
export type Checkout = Omit<Worktree, "repo" | "home">;

/** `git worktree list --porcelain -z`, paths in native form. Missing (prunable) and bare entries are left out. */
export async function listWorktrees(cwd: string): Promise<Checkout[]> {
    const list: Checkout[] = [];
    let cur: Partial<Checkout> & { skip?: boolean } = {};
    for (const f of fields((await git(cwd, ["worktree", "list", "--porcelain", "-z"])).out)) {
        if (f === "") {
            if (cur.path && cur.head && !cur.skip) list.push({ path: cur.path, head: cur.head, branch: cur.branch, isMain: list.length === 0 && !cur.skip });
            cur = {};
        } else if (f.startsWith("worktree ")) cur.path = native(f.slice(9));
        else if (f.startsWith("HEAD ")) cur.head = f.slice(5);
        else if (f.startsWith("branch ")) cur.branch = f.slice(7).replace(/^refs\/heads\//, "");
        else if (f === "bare" || f.startsWith("prunable")) cur.skip = true;
    }
    return list;
}

/** Branch commits are measured against: the setting, else origin's default branch, else main or master. */
export async function mainBranch(cwd: string, setting: string): Promise<string | undefined> {
    const tries = setting ? [setting] : [await text(cwd, ["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"], [0, 1]), "main", "master"];
    for (const ref of tries) {
        if (ref && (await git(cwd, ["rev-parse", "--verify", "-q", `${ref}^{commit}`], { ok: [0, 1] })).code === 0) return ref;
    }
    return undefined;
}

// --- Commits ---

/** `time`: committer time (unix seconds), compared like the commit times of historyStates. */
export interface CommitInfo { sha: string; subject: string; claude: boolean; time: number }

/** Non-merge commits on `head` missing from `main`, oldest first. Optionally hides patches main already has. */
export async function unmergedCommits(cwd: string, main: string, head: string, hideCommitsInMain: boolean): Promise<CommitInfo[]> {
    const range = hideCommitsInMain ? ["--cherry-pick", "--right-only", `${main}...${head}`] : [`${main}..${head}`];
    const out = (await git(cwd, ["log", "-z", "--reverse", "--no-merges", "--format=%H%x01%ct%x01%s%x01%b", ...range, "--"])).out;
    return fields(out).map(rec => {
        const [sha = "", time = "", subject = "", body = ""] = rec.split("\x01");
        return { sha, subject, claude: /noreply@anthropic\.com/i.test(body), time: Number(time) };
    });
}

const ZERO = /^0+$/;

/** Parse `--raw -z` records (":m1 m2 a b S\0path\0") into changes of `worktree`. Gitlinks (submodules) are skipped. */
function parseRaw(f: string[], worktree: string): FileChange[] {
    const changes: FileChange[] = [];
    for (let i = 0; i + 1 < f.length; i += 2) {
        const [m1, m2, a, b] = f[i]!.slice(1).split(" ");
        if (m1 === "160000" || m2 === "160000") continue;
        changes.push({
            worktree, path: f[i + 1]!, before: ZERO.test(a!) ? undefined : a, after: ZERO.test(b!) ? undefined : b,
            mode: ZERO.test(m2!) ? m1! : m2!, ...(ZERO.test(m1!) ? {} : { beforeMode: m1! }),
        });
    }
    return changes;
}

/** Changes a commit makes against its first parent (or the empty tree for a root commit). */
export async function commitChanges(cwd: string, sha: string): Promise<FileChange[]> {
    const f = fields((await git(cwd, ["diff-tree", "-r", "-z", "--no-renames", "--no-commit-id", "--root", "--no-abbrev", sha])).out);
    return parseRaw(f, cwd);
}

/**
 * `path\0blob` keys (`path\0-` for a deletion) of every state a path had in a commit reachable from `heads` and
 * committed since `since` (unix seconds), each with the newest committer time (seconds) that produced it.
 * Why committer time: a rebase or amend that recreates the state counts as a new commit, like the spec's "newer".
 * `since` only bounds the walk; the caller compares each step's own time.
 */
const histories = new Lru<string, Map<string, number>>(2); // keyed by heads and bound: a refresh without commits reuses it

export async function historyStates(cwd: string, heads: string[], since: number): Promise<Map<string, number>> {
    const key = `${heads.join(" ")} ${since}`;
    const hit = histories.get(key);
    if (hit) return hit;
    const out = (await git(cwd, ["log", "-z", "--format=%ct", "--raw", "--no-renames", "--no-abbrev", "--no-merges", `--since=@${since}`, ...heads, "--"])).out;
    const states = new Map<string, number>();
    // Output: per commit "ct\0", then "\n:raw\0path\0" and further ":raw\0path\0" records. Raw records start with ':'.
    const f = fields(out).map(s => s.replace(/^\n+/, ""));
    let time = 0;
    for (let i = 0; i < f.length; i++) {
        if (!f[i]!.startsWith(":")) { time = Number(f[i]); continue; }
        for (const c of parseRaw([f[i]!, f[++i] ?? ""], cwd)) {
            const k = `${c.path}\0${c.after ?? "-"}`;
            states.set(k, Math.max(states.get(k) ?? 0, time));
        }
    }
    histories.set(key, states);
    return states;
}

// --- Trees, index and working files ---

export interface Entry { mode: string; blob: BlobId; conflicted: boolean }

/** HEAD trees are immutable: cache by commit id. */
const trees = new Lru<string, Map<RepoPath, Entry>>(8);

/** Every blob entry of a commit's tree (`ls-tree -r`). */
export async function readTree(cwd: string, commit: string): Promise<Map<RepoPath, Entry>> {
    const hit = trees.get(commit);
    if (hit) return hit;
    const map = new Map<RepoPath, Entry>();
    for (const line of fields((await git(cwd, ["ls-tree", "-r", "-z", "--full-tree", commit])).out)) {
        const tab = line.indexOf("\t");
        const [mode, type, blob] = line.slice(0, tab).split(" ");
        if (type === "blob") map.set(line.slice(tab + 1), { mode: mode!, blob: blob!, conflicted: false });
    }
    trees.set(commit, map);
    return map;
}

/** Every index entry (`ls-files -s`). A path with stage 1-3 entries is conflicted. */
export async function readIndex(cwd: string): Promise<Map<RepoPath, Entry>> {
    const map = new Map<RepoPath, Entry>();
    for (const line of fields((await git(cwd, ["ls-files", "-s", "-z", "--full-name"])).out)) {
        const tab = line.indexOf("\t");
        const [mode, blob, stage] = line.slice(0, tab).split(" ");
        const path = line.slice(tab + 1);
        if (stage === "0") map.set(path, { mode: mode!, blob: blob!, conflicted: false });
        else map.set(path, { mode: mode!, blob: blob!, conflicted: true });
    }
    return map;
}

/** True when nothing is staged (index equals HEAD). */
export async function indexMatchesHead(cwd: string): Promise<boolean> {
    return (await git(cwd, ["diff", "--cached", "--quiet", "--no-ext-diff"], { ok: [0, 1] })).code === 0;
}

/**
 * Working files that differ from HEAD (content or mode), plus untracked files that are not ignored. Paths from the
 * worktree root, each with its working mode as git sees it (`core.fileMode` decides whether the exec bit counts);
 * undefined for untracked and deleted files, for which git reports none.
 */
export async function changedOnDisk(cwd: string): Promise<Map<RepoPath, string | undefined>> {
    const [diff, other] = await Promise.all([
        git(cwd, ["diff", "HEAD", "--raw", "-z", "--no-renames", "--no-abbrev", "--no-ext-diff", "--no-relative", "--"]),
        git(cwd, ["ls-files", "-o", "-z", "--exclude-standard", "--full-name"]),
    ]);
    const out = new Map<RepoPath, string | undefined>();
    const f = fields(diff.out);
    for (let i = 0; i + 1 < f.length; i += 2) {
        const m2 = f[i]!.slice(1).split(" ")[1]!;
        out.set(f[i + 1]!, ZERO.test(m2) ? undefined : m2);
    }
    for (const p of fields(other.out)) out.set(p, undefined);
    return out;
}

/** The subset of `paths` that git ignores. */
export async function ignored(cwd: string, paths: RepoPath[]): Promise<Set<RepoPath>> {
    if (!paths.length) return new Set();
    // check-ignore takes plain paths and refuses the literal-pathspec switch.
    const r = await git(cwd, ["check-ignore", "-z", "--stdin"], { input: paths.join("\0") + "\0", ok: [0, 1], env: { GIT_LITERAL_PATHSPECS: "0" } });
    return new Set(fields(r.out));
}

// --- Line ends ---

/**
 * How content at a path is hashed so that it matches what git stages there:
 * - "filter": clean filters and end-of-line conversion of the path (`--path`), the usual case;
 * - "autocrlf": the same with `core.autocrlf=false`, which keeps clean filters;
 * - "raw": no conversion at all (`--no-filters`).
 * Why: when the conversion is automatic (`text=auto`, or `core.autocrlf` without a `text` or `eol` attribute) and the
 * index entry already holds a CR, git leaves line ends alone (convert.c, `has_crlf_in_index`). `hash-object` reads no
 * index, so it converts anyway, and an unchanged CRLF file would hash to another blob than HEAD.
 */
export type EolMode = "filter" | "autocrlf" | "raw";

/** Hash mode per path of one worktree, judged against one reading of its index. Create one per refresh or pick. */
export interface Eol { mode(path: RepoPath): Promise<EolMode> }

/** Whether a blob holds a CR. Blobs are immutable: cached by id. */
const crBlobs = new Lru<BlobId, Promise<boolean>>(20_000);

export function eolRules(cwd: string, index?: Map<RepoPath, Entry>): Eol {
    const modes = new Map<RepoPath, Promise<EolMode>>();
    let entries: Promise<Map<RepoPath, Entry>> | undefined = index && Promise.resolve(index);
    let autocrlf: Promise<boolean> | undefined;
    const judge = async (path: RepoPath): Promise<EolMode> => {
        const entry = (await (entries ??= readIndex(cwd))).get(path);
        if (!entry || entry.conflicted) return "filter";
        let cr = crBlobs.get(entry.blob);
        if (!cr) crBlobs.set(entry.blob, (cr = readBlob(cwd, entry.blob).then(b => b.includes(13))));
        if (!(await cr)) return "filter";
        // check-attr -z prints "path\0attr\0value\0" per attribute, in the order asked.
        const f = fields((await git(cwd, ["check-attr", "-z", "text", "eol", "filter", "ident", "working-tree-encoding", "--", path])).out);
        const [textAttr, eol, filter, ident, encoding] = [2, 5, 8, 11, 14].map(i => f[i]);
        if (textAttr === "auto") {
            // Known issue: a clean filter, ident or encoding with a CR index entry cannot be matched by flags.
            return [filter, ident, encoding].every(v => v === "unspecified") ? "raw" : "filter";
        }
        if (textAttr !== "unspecified" || eol !== "unspecified") return "filter";
        autocrlf ??= text(cwd, ["config", "--get", "core.autocrlf"], [0, 1]).then(v => /^(true|input|yes|on|1)$/i.test(v));
        return (await autocrlf) ? "autocrlf" : "filter";
    };
    return {
        mode(path) {
            let m = modes.get(path);
            if (!m) modes.set(path, (m = judge(path)));
            return m;
        },
    };
}

/** argv of `hash-object` for content that git would stage at `path` (undefined: each file's own path). */
function hashArgs(mode: EolMode, path: RepoPath | undefined, write: boolean): string[] {
    const w = write ? ["-w"] : [];
    if (mode === "raw") return ["hash-object", ...w, "--no-filters"];
    return [...(mode === "autocrlf" ? ["-c", "core.autocrlf=false"] : []), "hash-object", ...w, ...(path === undefined ? [] : [`--path=${path}`])];
}

// --- Objects ---

/**
 * Hash files as if they lived at `path` (see EolMode), so a backup copy hashes exactly like the working file would.
 * One process per path; files of one path share it. `write` also stores them.
 */
export async function hashAs(cwd: string, path: RepoPath, files: string[], mode: EolMode, write = true): Promise<BlobId[]> {
    return (await text(cwd, [...hashArgs(mode, path, write), "--", ...files])).split("\n");
}

/** Store text as a blob, as if it lived at `path`. */
export async function hashContent(cwd: string, path: RepoPath, content: string, mode: EolMode): Promise<BlobId> {
    return (await git(cwd, [...hashArgs(mode, path, true), "--stdin"], { input: content })).out.toString().trim();
}

/** Hash working files by their own paths, one process per mode in use. `write` also stores them. */
export async function hashWorking(cwd: string, paths: RepoPath[], write: boolean, eol: Eol): Promise<BlobId[]> {
    const modes = await Promise.all(paths.map(p => eol.mode(p)));
    const out: BlobId[] = new Array(paths.length);
    await Promise.all((["filter", "autocrlf", "raw"] as const).map(async mode => {
        const idx = paths.flatMap((_, i) => (modes[i] === mode ? [i] : []));
        if (!idx.length) return;
        const r = await git(cwd, [...hashArgs(mode, undefined, write), "--stdin-paths"], { input: idx.map(i => paths[i]).join("\n") + "\n" });
        r.out.toString().trim().split("\n").forEach((id, k) => (out[idx[k]!] = id));
    }));
    return out;
}

/** Empty blob id per repo (sha1 or sha256), stored so merges can use it as a missing side. */
const empties = new Map<string, Promise<BlobId>>();
export function emptyBlob(cwd: string): Promise<BlobId> {
    let e = empties.get(cwd);
    if (!e) empties.set(cwd, (e = text(cwd, ["hash-object", "-w", "--stdin"])));
    return e;
}

/** 3-way merge of blobs in memory. Returns the merged blob, or undefined on conflict or binary content. */
export async function mergeBlobs(cwd: string, ours: BlobId, base: BlobId, theirs: BlobId): Promise<BlobId | undefined> {
    // Exit code: 0 clean, 1..127 the number of conflicts, 255 binary or unreadable input. Others (e.g. git < 2.43
    // without --object-id) throw, so they surface as errors instead of looking like conflicts.
    const r = await git(cwd, ["merge-file", "--object-id", ours, base, theirs], { ok: [...Array(128).keys(), 255] });
    return r.code === 0 ? r.out.toString().trim() : undefined;
}

/** Blob bytes. The id is validated by the caller. */
export async function readBlob(cwd: string, blob: BlobId): Promise<Buffer> {
    return (await git(cwd, ["cat-file", "blob", blob])).out;
}

// --- Snapshot stores (design: Prompt steps from hook snapshots) ---

/**
 * Env that reads a snapshot store's objects next to the repository's: the store as an alternate. Used for reads only;
 * a write with it would find store objects in the alternate and skip them.
 */
const storeEnv = (store: string): NodeJS.ProcessEnv => ({ GIT_ALTERNATE_OBJECT_DIRECTORIES: `${store}/objects` });

/** One changed path between two trees. Gitlinks and symbolic links count as absent, like everywhere else. */
export interface TreeChange { path: RepoPath; from: BlobId | undefined; to: BlobId | undefined }

/** Blob id of a raw record side, or undefined for an absent side, a gitlink or a symbolic link. */
const blobSide = (mode: string, id: string): BlobId | undefined => (ZERO.test(id) || mode === "160000" || mode === "120000" ? undefined : id);

/**
 * Changed paths of each tree pair, in input order, by one `diff-tree -r -z --no-renames --stdin` over all pairs. Git
 * prints each input line as a header ("t1 t2\n", a newline even with -z, also for pairs without changes), then the
 * pair's raw records (":m1 m2 a b S\0path\0"). Headers and records are told apart by the record's leading colon.
 */
export async function diffTrees(cwd: string, store: string, pairs: [string, string][]): Promise<TreeChange[][]> {
    if (!pairs.length) return [];
    const input = pairs.map(([a, b]) => `${a} ${b}\n`).join("");
    const s = (await git(cwd, ["diff-tree", "-r", "-z", "--no-renames", "--stdin"], { input, env: storeEnv(store) })).out.toString();
    const out: TreeChange[][] = [];
    for (let i = 0; i < s.length;) {
        if (s[i] !== ":") {
            out.push([]);
            i = s.indexOf("\n", i) + 1 || s.length;
            continue;
        }
        const meta = s.indexOf("\0", i), end = s.indexOf("\0", meta + 1);
        if (meta < 0 || end < 0 || !out.length) throw new GitError("git diff-tree: malformed output");
        const [m1, m2, a, b] = s.slice(i + 1, meta).split(" ");
        const from = blobSide(m1!, a!), to = blobSide(m2!, b!);
        if (from !== to) out[out.length - 1]!.push({ path: s.slice(meta + 1, end), from, to });
        i = end + 1;
    }
    if (out.length !== pairs.length) throw new GitError("git diff-tree: missing pairs");
    return out;
}

/**
 * Copy objects from a store into the repository: `cat-file --batch-check` finds those the repository lacks, then
 * `pack-objects --stdout` with the store as alternate, piped into `unpack-objects` without it. At most three processes
 * for any number of ids. The pack is held in memory; it only holds blobs the repository lacks.
 * Why: a staged blob must never live only in the store, which is deleted with its session.
 */
export async function copyObjects(cwd: string, store: string, ids: BlobId[]): Promise<void> {
    if (!ids.length) return;
    const check = await git(cwd, ["cat-file", "--batch-check"], { input: ids.join("\n") + "\n" });
    const missing = check.out.toString().split("\n").filter(l => l.endsWith(" missing")).map(l => l.slice(0, -8));
    if (!missing.length) return;
    const pack = await git(cwd, ["pack-objects", "-q", "--stdout"], { input: missing.join("\n") + "\n", env: storeEnv(store) });
    await git(cwd, ["unpack-objects", "-q"], { input: pack.out });
}

/**
 * Blob id of `path` in a store's tree (`ls-tree`, run from the worktree's top). null: the tree lacks it. undefined:
 * it is no regular file there (a directory, a gitlink or a symbolic link).
 */
export async function treeBlob(cwd: string, store: string, tree: string, path: RepoPath): Promise<BlobId | null | undefined> {
    const f = fields((await git(cwd, ["ls-tree", "-z", tree, "--", path], { env: storeEnv(store) })).out);
    const m = f.length === 1 ? /^(\d+) blob ([0-9a-f]+)\t/.exec(f[0]!) : null;
    return !f.length ? null : m && m[1] !== "120000" ? m[2]! : undefined;
}

// --- The only index write ---

export type IndexWrite = { path: RepoPath; mode: string; blob: BlobId } | { path: RepoPath; remove: true };

/** An `index.lock` of a pick target exists: another git process works on that index. Nothing was written. */
export class IndexBusy extends GitError {
    constructor(readonly worktree: string) { super(`index.lock exists in ${worktree}`); }
}

/** Index file of a worktree (`rev-parse --git-path index`), absolute. A linked worktree's lives in its own git dir. */
async function indexPath(cwd: string): Promise<string> {
    return path.resolve(cwd, await text(cwd, ["rev-parse", "--git-path", "index"]));
}

/**
 * Write the entries of several indexes, all or none (design: One view of the workspace).
 * 1. Lock: create every `index.lock` exclusively, in path order. An existing one throws IndexBusy before anything is
 *    written; the locks taken so far are removed.
 * 2. Build: under its lock, copy each index and apply its entries to the copy by one `update-index -z --index-info`
 *    (GIT_INDEX_FILE). A failure here leaves every index untouched.
 * 3. Swap: rename each copy over its index. This is git's own protocol (it renames `index.lock`), with the lock held
 *    so that no other git process writes in between.
 * Only a failure between two renames of phase 3 leaves a partial write (see the design's limits).
 */
export async function writeIndexes(parts: { cwd: string; entries: IndexWrite[]; zero: string }[]): Promise<void> {
    const todo = (await Promise.all(parts.filter(p => p.entries.length).map(async p => ({ ...p, file: await indexPath(p.cwd) }))))
        .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    const locks: string[] = [], copies: string[] = [];
    try {
        // --- 1. Lock ---
        for (const p of todo) {
            try {
                await (await fs.open(`${p.file}.lock`, "wx")).close();
            } catch (e: any) {
                throw e?.code === "EEXIST" ? new IndexBusy(p.cwd) : e;
            }
            locks.push(`${p.file}.lock`);
        }
        // --- 2. Build ---
        for (const p of todo) {
            const copy = `${p.file}.worktrack`;
            copies.push(copy);
            // A missing index (no file staged ever) starts empty.
            await fs.copyFile(p.file, copy).catch((e: any) => { if (e?.code !== "ENOENT") throw e; });
            const input = p.entries.map(e => ("remove" in e ? `0 ${p.zero}\t${e.path}` : `${e.mode} ${e.blob}\t${e.path}`) + "\0").join("");
            await git(p.cwd, ["update-index", "-z", "--index-info"], { input, env: { GIT_INDEX_FILE: copy } });
        }
        // --- 3. Swap ---
        for (const [i, p] of todo.entries()) await fs.rename(copies[i]!, p.file);
    } finally {
        await Promise.all([...copies, ...locks].map(f => fs.rm(f, { force: true }).catch(() => {})));
    }
}
