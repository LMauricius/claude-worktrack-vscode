import { promises as fs } from "fs";
import * as path from "path";
import { claudeHome } from "../records/locate";
import { MATCHER } from "../records/snapshots";

/**
 * Snapshot hooks in Claude Code's user settings (design: Prompt steps from hook snapshots). The only write to Claude
 * Code's files (convention: Read-only records, which names this exception). Free of vscode: the commands hold the
 * dialogs. Our entries are recognized by the script's file name inside a storage folder of this extension, so that a
 * script that moved (another editor profile, another install) is still found and replaced.
 */

/** Hook events and the argument each passes to the script. */
const EVENTS: [event: string, at: "pre" | "post"][] = [["PreToolUse", "pre"], ["PostToolUse", "post"], ["PostToolUseFailure", "post"]];

/** Seconds Claude Code waits for one snapshot before it kills the hook. */
const TIMEOUT = 10;

export type HookState = "absent" | "installed" | "outdated";

// --- Utilities ---

/**
 * The hook command for a script path. Forward slashes, single-quoted: Claude Code runs hooks through a shell (the one
 * of Git for Windows on Windows), and storage paths may hold spaces ("Application Support").
 */
function command(script: string, at: "pre" | "post"): string {
    return `sh '${script.split(path.sep).join("/").replace(/'/g, `'\\''`)}' ${at}`;
}

/** Whether a hook command is one of ours, for any script location: a global storage folder is `<publisher>.claude-worktrack`. */
const OURS = /\/[^/']*claude-worktrack\/snapshot\.sh' (?:pre|post)$/i;
const isOurs = (h: any): boolean => typeof h?.command === "string" && OURS.test(h.command);

/** The settings file, with symbolic links resolved: a rename must replace the target, never the link (dotfiles). */
async function settingsFile(): Promise<string> {
    const file = path.join(claudeHome(), "settings.json");
    return fs.realpath(file).catch(() => file);
}

/** Settings text ("" when the file does not exist) and its parsed object. Throws when it is no JSON object. */
async function readSettings(file: string): Promise<{ text: string; data: Record<string, any> }> {
    const text = await fs.readFile(file, "utf8").catch((e: any) => { if (e?.code === "ENOENT") return ""; throw e; });
    const data = text.trim() ? JSON.parse(text) : {};
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Claude Code's settings.json does not hold a JSON object.");
    return { text, data };
}

/** `data` without our hook entries. Groups and events left empty by that go too; everything else is kept as it was. */
function withoutOurs(data: Record<string, any>): Record<string, any> {
    const hooks = data["hooks"];
    if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) return data;
    const out: Record<string, any> = {};
    for (const [event, groups] of Object.entries<any>(hooks)) {
        if (!Array.isArray(groups)) { out[event] = groups; continue; }
        const kept = groups.flatMap(g => {
            if (!Array.isArray(g?.hooks) || !g.hooks.some(isOurs)) return [g];
            const rest = g.hooks.filter((h: any) => !isOurs(h));
            return rest.length ? [{ ...g, hooks: rest }] : [];
        });
        if (kept.length) out[event] = kept;
    }
    const { hooks: _, ...rest } = data;
    return Object.keys(out).length ? { ...data, hooks: out } : rest;
}

/**
 * Change the settings with `change` and write them in place of the file: a temporary file with the old file's mode
 * (settings may hold tokens), then a rename. When the file changed between reading and renaming (Claude Code writes
 * it too), the change is made again on the new content, once; a second race throws and writes nothing.
 */
async function update(change: (data: Record<string, any>) => Record<string, any>): Promise<void> {
    const file = await settingsFile();
    for (let attempt = 0; ; attempt++) {
        const { text, data } = await readSettings(file);
        const next = JSON.stringify(change(data), null, 2) + "\n";
        if (next === text) return;
        const mode = (await fs.stat(file).catch(() => undefined))?.mode ?? 0o600;
        const tmp = `${file}.worktrack-${process.pid}.tmp`;
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(tmp, next, { mode: mode & 0o777 });
        try {
            if ((await fs.readFile(file, "utf8").catch(() => "")) !== text) {
                if (attempt) throw new Error("Claude Code's settings.json kept changing while it was written. Nothing was changed; try again.");
                continue;
            }
            await fs.rename(tmp, file);
            return;
        } finally {
            await fs.rm(tmp, { force: true });
        }
    }
}

// --- API ---

/** Whether the user settings hold our hooks, and whether every event points at `script` with the current matcher. */
export async function hookState(script: string): Promise<HookState> {
    const { data } = await readSettings(await settingsFile()).catch(() => ({ data: {} as Record<string, any> }));
    const hooks = data["hooks"] ?? {};
    const ours = (event: string) => (Array.isArray(hooks[event]) ? hooks[event] : []).flatMap((g: any) =>
        (Array.isArray(g?.hooks) ? g.hooks : []).filter(isOurs).map((h: any) => ({ matcher: g.matcher, command: h.command })));
    const found = EVENTS.map(([event, at]) => ({ at, list: ours(event) }));
    if (found.every(f => !f.list.length)) return "absent";
    const exact = found.every(f => f.list.length === 1 && f.list[0].matcher === MATCHER && f.list[0].command === command(script, f.at));
    return exact ? "installed" : "outdated";
}

/** Add our hook entries (replacing older ones of ours), keeping every other key and hook. Refuses unparsable settings. */
export async function installHooks(script: string): Promise<void> {
    await update(data => {
        const clean = withoutOurs(data);
        const hooks = { ...(clean["hooks"] ?? {}) };
        for (const [event, at] of EVENTS) {
            const entry = { matcher: MATCHER, hooks: [{ type: "command", command: command(script, at), timeout: TIMEOUT }] };
            hooks[event] = [...(Array.isArray(hooks[event]) ? hooks[event] : []), entry];
        }
        return { ...clean, hooks };
    });
}

/** Remove our hook entries, the same way. The stores of snapshots stay. */
export async function removeHooks(): Promise<void> {
    await update(withoutOurs);
}

/**
 * Copy the bundled script to `dir` (the extension's global storage), so that the path in the settings survives
 * updates. Written to a temporary file and renamed: a running hook keeps reading the old file, since sh reads a
 * script as it goes. Returns the script's path.
 */
export async function placeScript(bundled: string, dir: string): Promise<string> {
    const script = path.join(dir, "snapshot.sh");
    const want = await fs.readFile(bundled);
    const have = await fs.readFile(script).catch(() => undefined);
    if (have?.equals(want)) return script;
    await fs.mkdir(dir, { recursive: true });
    const tmp = `${script}.${process.pid}.tmp`;
    await fs.writeFile(tmp, want, { mode: 0o755 });
    await fs.rename(tmp, script);
    return script;
}
