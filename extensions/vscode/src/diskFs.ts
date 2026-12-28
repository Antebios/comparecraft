/**
 * The extension host's disk for folder file operations (folderActions.ts): local windows, and the remote
 * computer in remote windows. Copies keep times and permissions; `trash` decides where deleted items go
 * (trash.ts). Node extension hosts only.
 */
import { chmod, copyFile, lstat, lutimes, mkdir, readdir, readFile, realpath, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ItemStat, OpsFs } from "./folderActions";
import { samePath, withinFolder } from "./paths";

const missing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");

// Node passes times as floating-point seconds, and older versions (Node 20, as in VS Code 1.95) truncate
// them below the millisecond about half the time; the middle of a millisecond always keeps the millisecond
// the comparison engines read.
const seconds = (ms: number) => (Math.floor(ms) + 0.5) / 1000;

export async function diskStat(file: string): Promise<ItemStat | undefined> {
  let entry;
  try {
    entry = await lstat(file);
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
  if (entry.isSymbolicLink()) {
    const target = await stat(file).catch(() => undefined);
    return {
      type: "link",
      target: !target ? "missing" : target.isDirectory() ? "folder" : target.isFile() ? "file" : "other",
      size: target?.isFile() ? target.size : 0,
      mtime: target ? Math.floor(target.mtimeMs) : null,
      mode: entry.mode & 0o7777
    };
  }
  const folder = entry.isDirectory();
  return { type: folder ? "folder" : entry.isFile() ? "file" : "other", size: folder ? 0 : entry.size, mtime: Math.floor(entry.mtimeMs), mode: entry.mode & 0o7777 };
}

/** The real path of the deepest existing folder on the way to `file`, with the missing rest appended. */
async function realOrMissing(file: string): Promise<string> {
  const rest: string[] = [];
  for (let current = path.resolve(file); ; current = path.dirname(current)) {
    try {
      return path.join(await realpath(current), ...rest);
    } catch (error) {
      if (!missing(error) || path.dirname(current) === current) throw error;
      rest.unshift(path.basename(current));
    }
  }
}

/** `target` must resolve to `root` or inside it; folders that don't exist yet can't be links. */
export async function assertInside(root: string, target: string): Promise<void> {
  const [realRoot, resolved] = await Promise.all([realOrMissing(root), realOrMissing(target)]);
  if (!samePath(resolved, realRoot) && !withinFolder(realRoot, resolved)) {
    throw new Error(`${target} is outside ${root} through a symbolic link.`);
  }
}

/** The disk as an `OpsFs`; `trash` moves an item to a trash or returns false (trash.ts). */
export function diskFs(trash: (file: string) => Promise<boolean>): OpsFs {
  return {
    lstat: diskStat,
    list: file => readdir(file),
    readFile: file => readFile(file),
    writeFile: (file, data) => writeFile(file, data),
    async mkdir(file) {
      await mkdir(file, { recursive: true });
    },
    async copyFile(from, to) {
      const source = await stat(from);
      // libuv copies the permission bits too.
      await copyFile(from, to);
      await utimes(to, seconds(source.atimeMs), seconds(source.mtimeMs));
    },
    rename: (from, to) => rename(from, to),
    remove: file => rm(file, { recursive: true }),
    trash,
    async setMtime(file, ms) {
      const entry = await lstat(file);
      await lutimes(file, seconds(entry.atimeMs), seconds(ms));
    },
    async chmod(file, mode, mask) {
      // On Windows Node changes only the read-only attribute, from the owner-write bit.
      const current = (await stat(file)).mode & 0o7777;
      await chmod(file, (current & ~mask) | (mode & mask));
    },
    assertInside
  };
}
