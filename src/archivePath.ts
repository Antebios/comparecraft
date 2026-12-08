// Paths of archives, which Folder Compare reads as folders, and of the read-only items inside
// them. Which names are archives follows the Archive Types masks, as `archive::format_of` does
// in the engine.
import { ARCHIVE_TYPES, type ArchiveTypeId } from "./archiveTypes";
import { settings } from "./settings";
import { isEmbedded } from "./host";

/** Path segments, split at `/` and `\`. */
const segments = (path: string) => path.split("/").flatMap((s) => s.split("\\")).filter(Boolean);

/** Case-insensitive match of a name against a mask with `*` and `?`. */
export function globMatch(mask: string, name: string): boolean {
  // Memoised per (mask, name) position, so masks with many `*` stay linear in mask × name.
  const seen = new Map<number, boolean>();
  const go = (m: number, n: number): boolean => {
    const key = m * (name.length + 1) + n;
    const known = seen.get(key);
    if (known !== undefined) return known;
    const result = step(m, n);
    seen.set(key, result);
    return result;
  };
  const step = (m: number, n: number): boolean => {
    if (m === mask.length) return n === name.length;
    if (mask[m] === "*") return go(m + 1, n) || (n < name.length && go(m, n + 1));
    return n < name.length && (mask[m] === "?" || mask[m].toLowerCase() === name[n].toLowerCase()) && go(m + 1, n + 1);
  };
  return go(0, 0);
}

/** Length of the archive part at the end of `name` for a mask (as `archive::suffix_len`). */
function suffixLength(mask: string, name: string): number {
  const rest = mask.startsWith("*") ? mask.slice(1) : undefined;
  if (rest !== undefined && !rest.includes("*") && !rest.includes("?")) return rest.length;
  const dot = name.lastIndexOf(".");
  return dot < 0 ? 0 : name.length - dot;
}

/** The masks of one archive type from the settings (or its defaults). */
export const typeMasks = (id: ArchiveTypeId): string[] =>
  (settings.archiveTypes?.[id] ?? ARCHIVE_TYPES.find((t) => t.id === id)?.masks ?? "")
    .split(";")
    .map((m) => m.trim())
    .filter(Boolean);

/** The archive type a file name stands for; of the matching masks the longest wins. */
export function archiveTypeOf(name: string): ArchiveTypeId | undefined {
  const matches = ARCHIVE_TYPES.flatMap((t) => typeMasks(t.id).map((mask) => ({ id: t.id, mask })))
    .filter(({ mask }) => globMatch(mask, name) && name.length > suffixLength(mask, name));
  return matches.reduce<{ id: ArchiveTypeId; mask: string } | undefined>((best, m) => (!best || m.mask.length > best.mask.length ? m : best), undefined)?.id;
}

/** Whether a file name is an archive name. */
export const hasArchiveExt = (name: string): boolean => archiveTypeOf(name) !== undefined;

/** Whether a path names the archive file itself (its last segment is an archive name). */
export const isArchiveFile = (path: string) => hasArchiveExt(segments(path).at(-1) ?? "");

/** Whether a path names an item inside an archive: an earlier segment is an archive name. */
export const isArchiveMember = (path: string) => segments(path).slice(0, -1).some(hasArchiveExt);

/**
 * Whether these files open as folders of their contents: two or more archives, in the desktop app.
 * The VS Code extension reads files itself, so it keeps archives as files.
 */
export const opensAsArchiveFolders = (paths: string[]) => !isEmbedded() && paths.length > 1 && paths.every(isArchiveFile);
