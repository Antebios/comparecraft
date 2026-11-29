/**
 * Copy to Right/Left for folder panels, on the extension host's disk (VS Code desktop and remote windows),
 * like the desktop app: a copied folder merges into an existing one, files replace existing files and keep
 * their modification time and permissions. Unlike the desktop app it never writes through a symbolic link
 * or outside the receiving compared folder, and never replaces a file with a folder or a folder with a file.
 * Node extension hosts only.
 */
import type { Stats } from "node:fs";
import { copyFile, lstat, mkdir, readdir, realpath, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { withinFolder } from "./paths";
import { CancelledError, type CopyProgress } from "./virtualFolders";

const missing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");

const lstatIfExists = (file: string): Promise<Stats | undefined> =>
  lstat(file).catch(error => { if (missing(error)) return undefined; throw error; });

/** Copies the file or folder `from` to `to`, which must lie inside the compared folder `targetRoot`. */
export async function copyItem(from: string, to: string, targetRoot: string, progress?: CopyProgress): Promise<void> {
  const target = path.resolve(to);
  await assertInside(path.resolve(targetRoot), target);
  await copyTree(path.resolve(from), target, { files: 0, bytes: 0 }, progress);
}

/** The deepest existing folder on the way to `target` must resolve to `root` or a folder inside it. */
async function assertInside(root: string, target: string): Promise<void> {
  const realRoot = await realpath(root);
  for (let current = target; ; current = path.dirname(current)) {
    let resolved: string;
    try {
      resolved = await realpath(current);
    } catch (error) {
      if (missing(error) && path.dirname(current) !== current) continue;
      throw error;
    }
    if (resolved !== realRoot && !withinFolder(realRoot, resolved)) {
      throw new Error(`${target} is outside ${root} through a symbolic link.`);
    }
    return;
  }
}

async function copyTree(from: string, to: string, counts: { files: number; bytes: number }, progress?: CopyProgress): Promise<void> {
  if (progress?.cancelled()) throw new CancelledError();
  const entry = await lstat(from);
  const source = entry.isSymbolicLink() ? await stat(from) : entry;
  const existing = await lstatIfExists(to);
  if (existing?.isSymbolicLink()) throw new Error(`${to} is a symbolic link, which CompareCraft doesn't copy over.`);
  if (source.isDirectory()) {
    // Following linked folders could copy without end; the desktop app doesn't copy them either.
    if (entry.isSymbolicLink()) throw new Error(`${from} is a symbolic link to a folder, which CompareCraft doesn't copy.`);
    if (existing && !existing.isDirectory()) throw new Error(`${to} is a file; CompareCraft doesn't replace a file with a folder.`);
    await mkdir(to, { recursive: true });
    for (const name of await readdir(from)) await copyTree(path.join(from, name), path.join(to, name), counts, progress);
    return;
  }
  if (!source.isFile()) throw new Error(`${from} is not a regular file or folder.`);
  if (existing?.isDirectory()) throw new Error(`${to} is a folder; CompareCraft doesn't replace a folder with a file.`);
  await mkdir(path.dirname(to), { recursive: true });
  await copyFile(from, to);
  // Node passes times as floating-point seconds, and older versions (Node 20, as in VS Code 1.95) truncate
  // them below the millisecond about half the time; the middle of the source's millisecond always keeps
  // the millisecond the comparison engines read.
  const seconds = (ms: number) => (Math.floor(ms) + 0.5) / 1000;
  await utimes(to, seconds(source.atimeMs), seconds(source.mtimeMs));
  counts.files++;
  counts.bytes += source.size;
  progress?.report(counts.files, counts.bytes);
}
