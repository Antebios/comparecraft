// Copies and deletes inside zip archives rewrite the archive, so they run only after the user
// confirms them. Other archive types stay read-only.
import type { Action } from "./api";
import { hasArchiveExt } from "./archivePath";
import { ask } from "./host";

/** Extensions of the archives that can be written into. Mirrors `archive::is_writable` in the engine. */
const WRITABLE_EXTS: readonly string[] = ["zip", "jar", "war", "ear"];

const extOf = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();

/** Path segments, split at `/` and `\`. */
const segments = (path: string) => path.split("/").flatMap((s) => s.split("\\"));

/** The name of the archive a path lies inside (its first archive segment), or undefined. */
function archiveName(path: string): string | undefined {
  const parts = segments(path);
  return parts.slice(0, -1).find((s) => s !== "" && hasArchiveExt(s));
}

/** Whether an action copies into or deletes from inside a writable archive. */
const writesArchive = (a: Action) => {
  const name = archiveName(a.to);
  return (a.op === "copy" || a.op === "delete") && name !== undefined && WRITABLE_EXTS.includes(extOf(name));
};

/**
 * Asks before actions that change zip archives and marks them as confirmed.
 * Returns the actions to run, or null when the user cancels.
 */
export async function confirmArchiveWrites(actions: Action[]): Promise<Action[] | null> {
  const writes = actions.filter(writesArchive);
  if (!writes.length) return actions;
  const names = [...new Set(writes.map((a) => archiveName(a.to)))].join(", ");
  const text =
    `${writes.length} operation(s) will change ${names}.\n` +
    "The archive is rewritten with the changes; replaced or deleted items can't be restored from the trash.\n\nContinue?";
  if (!(await ask(text, { title: "Change Archive", kind: "warning" }))) return null;
  return actions.map((a) => (writes.includes(a) ? { ...a, archiveWrite: true } : a));
}
