import { todo } from "../util/todo";

/**
 * Pick a commit-subject-like name from the first available source (convention: Names state the intent):
 * plan title, single task, previous name for follow-ups, first prompt sentence without openers, file names.
 * Offline only.
 */
export function nameFor(hints: string[], previous: string | undefined, files: string[]): string {
    return todo("nameFor");
}
