// Archive types with their default name masks. Mirrors `archive::TYPES` in the engine, which
// reads the same `archiveTypes` setting (type id -> `;`-separated masks).

/** Archive types as Options › Archive Types lists them. */
export const ARCHIVE_TYPES = [
  { id: "zip", type: "Zip", masks: "*.zip;*.jar;*.war;*.ear" },
  { id: "tar", type: "Tar", masks: "*.tar" },
  { id: "tar-gz", type: "Tar + gzip", masks: "*.tar.gz;*.tgz" },
  { id: "tar-bz2", type: "Tar + bzip2", masks: "*.tar.bz2;*.tbz2;*.tbz" },
  { id: "tar-xz", type: "Tar + xz", masks: "*.tar.xz;*.txz" },
  { id: "tar-zst", type: "Tar + zstd", masks: "*.tar.zst;*.tzst" },
  { id: "7z", type: "7-Zip", masks: "*.7z" },
  { id: "rar", type: "RAR", masks: "*.rar" },
  { id: "deb", type: "Debian package", masks: "*.deb;*.udeb;*.ddeb" },
  { id: "gz", type: "Gzip (one file)", masks: "*.gz" },
  { id: "bz2", type: "Bzip2 (one file)", masks: "*.bz2" },
  { id: "xz", type: "Xz (one file)", masks: "*.xz" },
  { id: "zst", type: "Zstd (one file)", masks: "*.zst" },
] as const;

export type ArchiveTypeId = (typeof ARCHIVE_TYPES)[number]["id"];

/** The default `archiveTypes` setting. */
export const defaultArchiveTypes = (): Record<string, string> => Object.fromEntries(ARCHIVE_TYPES.map((t) => [t.id, t.masks]));
