import * as path from "path";
import { eolRules, indexMatchesHead, mainBranch, readTree, type Eol } from "../git/git";
import { blobStore } from "../model/blobs";
import { rebuildSession } from "../model/rebuild";
import { buildTimeline } from "../model/timeline";
import { targets } from "../pick/engine";
import { computeMarks } from "../pick/marks";
import { busySessions, transcripts } from "../records/locate";
import type { Store } from "../state/store";
import type { Mark, Row, RowId } from "../types";
import { within } from "../util/paths";
import type { Layout } from "./locate";

/**
 * Everything the view shows, from a layout and the settings: sessions → timeline → marks. Free of vscode (the store
 * is only used through its methods), so it runs in tests outside the editor.
 */

export interface Settings { mainBranch: string; hideCommitsInMain: boolean }

export async function collect(layout: Layout, settings: Settings, store: Store): Promise<{ rows: Row[]; marks: Map<RowId, Mark> }> {
    const { worktrees, homes, folders } = layout;

    // --- Records: sessions started in a worktree or a workspace folder ---
    const [mains, busy, files, ts] = await Promise.all([
        Promise.all([...homes].map(async ([repo, home]) => [repo, await mainBranch(home.path, settings.mainBranch)] as const)).then(m => new Map(m)),
        busySessions(),
        transcripts([...worktrees.map(w => w.path), ...folders]),
        // One index reading per home worktree and refresh: it comes with the pick target, so marks and hashes agree.
        targets(layout),
    ]);
    const inside = (p: string | undefined) => !!p && [...worktrees.map(w => w.path), ...folders].some(r => within(r, p));
    const eols = new Map<string, Eol>([...homes.values()].map(h => [h.path, ts.get(h.path)!.eol]));
    const eol = (wt: string): Eol => { let e = eols.get(wt); if (!e) eols.set(wt, (e = eolRules(wt))); return e; };
    const blobs = blobStore(worktrees, eol);
    const sessions = (await Promise.all(files.map(f => rebuildSession(f, busy.has(path.basename(f, ".jsonl")), blobs))))
        .filter(s => inside(s.transcript.cwd) && s.prompts.some(p => p.steps.length)) // the lossy dir name only nominated it
        .map(s => ({ title: s.transcript.customTitle ?? s.transcript.aiTitle, prompts: s.prompts }))
        .sort((a, b) => Date.parse(a.prompts[0]!.time) - Date.parse(b.prompts[0]!.time));

    // --- Staged marks: an index that matches its HEAD clears the marks of its own target ---
    await Promise.all([...homes.values()].map(async h => {
        const version = store.stagedVersion(h.path); // before the test: a pick that marks rows after it keeps them
        if (await indexMatchesHead(h.path)) await store.clearStaged(h.path, version);
    }));

    // --- Timeline and marks ---
    const trees = new Map(await Promise.all(worktrees.map(async w => [w.path, await readTree(w.path, w.head)] as const)));
    const rows = await buildTimeline({
        layout, trees, main: mains, hideCommitsInMain: settings.hideCommitsInMain, sessions,
        isHidden: store.isHidden, showHidden: store.showHidden, eol,
    });
    const marks = await computeMarks(rows, ts, store.isHidden, h => store.staged(h), trees);
    return { rows, marks };
}
