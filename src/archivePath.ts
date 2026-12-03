// Paths of archives, which Folder Compare reads as folders, and of the read-only items inside
// them. Mirrors `archive::SUFFIXES` in the engine.

/** Archive types with their name masks, as the Options › Archive Types page lists them. */
export const ARCHIVE_TYPES = [
  { type: "Zip", masks: ["*.zip", "*.jar", "*.war", "*.ear"] },
  { type: "Tar", masks: ["*.tar", "*.tar.gz", "*.tgz", "*.tar.bz2", "*.tbz2", "*.tbz", "*.tar.xz", "*.txz"] },
  { type: "7-Zip", masks: ["*.7z"] },
  { type: "RAR", masks: ["*.rar"] },
  { type: "Gzip, bzip2, xz (one file)", masks: ["*.gz", "*.bz2", "*.xz"] },
] as const;

/** Last extensions that mark an archive (".tar.gz" ends in "gz"). */
export const ARCHIVE_EXTS = ["zip", "jar", "war", "ear", "tar", "tgz", "tbz2", "tbz", "txz", "7z", "rar", "gz", "bz2", "xz"] as const;

/** Path segments, split at `/` and `\`. */
const segments = (path: string) => path.split("/").flatMap((s) => s.split("\\")).filter(Boolean);

/** Whether a file name has an archive extension. */
export function hasArchiveExt(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return dot > 0 && (ARCHIVE_EXTS as readonly string[]).includes(name.slice(dot + 1).toLowerCase());
}

/** Whether a path names the archive file itself (its last segment has an archive extension). */
export const isArchiveFile = (path: string) => hasArchiveExt(segments(path).at(-1) ?? "");

/** Whether a path names an item inside an archive: an earlier segment has an archive extension. */
export const isArchiveMember = (path: string) => segments(path).slice(0, -1).some(hasArchiveExt);
