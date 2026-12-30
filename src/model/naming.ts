import * as path from "path";
import type { Origin } from "../types";

/**
 * Commit-subject-like names (convention: Names state the intent), offline. Sources used here, in order:
 * the previous name for a follow-up, the first sentence of the prompt or of Claude's text (without openers and
 * markdown emphasis), the changed file names.
 * Plan titles and tracked tasks are not read yet.
 */

const OPENERS = /^(?:(?:please|pls|ok(?:ay)?|so|now|hey|great|thanks|alright|then|and|also|next)\b[\s,.!:]*|(?:can|could|would|will) you\s+|let'?s\s+|let me\s+|i'?ll\s+|i will\s+|i (?:want|need|would like) you to\s+)+/i;
const FOLLOW_UP = /^(?:y(?:es|ep|eah)?|ok(?:ay)?|sure|go(?: ahead| on)?|do it|proceed|continue|fine|sounds good|lgtm)\b/i;

/** Origin of a prompt from its markup. */
export function originOf(text: string): Origin {
    return text.startsWith("<command-name>") || text.startsWith("<command-message>") ? "slash" : text.startsWith("<bash-input>") ? "shell" : "prompt";
}

export function nameFor(text: string, previous: string | undefined, files: string[]): string {
    const tag = (t: string) => text.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`))?.[1]?.trim();
    let name: string;
    const command = tag("command-name");
    const shell = tag("bash-input");
    if (command) name = [command.startsWith("/") ? command : `/${command}`, tag("command-args")].filter(Boolean).join(" ");
    else if (shell) name = `$ ${shell}`;
    else {
        const plain = text.replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, " ").replace(/\*\*|`/g, "").trim();
        if (previous && plain.split(/\s+/).length <= 4 && FOLLOW_UP.test(plain)) return previous;
        name = (plain.split(/(?<=[.!?])\s|\n/)[0] ?? "").replace(OPENERS, "").replace(/[:.]$/, "").trim();
        name = name.charAt(0).toUpperCase() + name.slice(1);
    }
    if (!name) name = files.map(f => path.basename(f)).join(", ") || "(no prompt text)";
    return name.length > 80 ? name.slice(0, 79) + "…" : name;
}
