// Paths of archives (zip, jar, war, ear), which Folder Compare reads as folders, and of the
// read-only items inside them. Mirrors `archive::ZIP_EXTS` in the engine.

export const ARCHIVE_EXTS = ["zip", "jar", "war", "ear"] as const;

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
