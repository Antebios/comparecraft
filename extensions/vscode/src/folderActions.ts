/**
 * File operations of folder panels (Copy, Move, Delete, Rename, New Folder, Touch, Attributes), with the
 * desktop app's semantics: a copied or moved folder merges into an existing one, a file replaces a file, and an
 * item of the other kind in the way is discarded first (to the trash where possible). The same algorithms run
 * on the extension host's disk (diskFs.ts) and through VS Code's file system API (providerFs.ts), and across
 * the two. Unlike the desktop app they never write through or over a symbolic link.
 * Browser-safe: no Node or VS Code imports.
 */
import { basename, dirname, joinPath } from "./paths";

export type ItemType = "file" | "folder" | "link" | "other";

export interface ItemStat {
  readonly type: ItemType;
  /** For links: what the link points to. */
  readonly target?: "file" | "folder" | "other" | "missing";
  /** Of the item, or for links of what they point to. */
  readonly size: number;
  readonly mtime: number | null;
  /** Permission bits where the file system has them. */
  readonly mode: number | null;
}

/** One storage: the extension host's disk, or VS Code file system providers. */
export interface OpsFs {
  /** Without following a symbolic link; undefined when nothing exists. */
  lstat(path: string): Promise<ItemStat | undefined>;
  list(path: string): Promise<string[]>;
  readFile(path: string): Promise<Uint8Array>;
  /** Creates or replaces a file whose folder exists. */
  writeFile(path: string, data: Uint8Array): Promise<void>;
  /** Creates a folder and missing parents; succeeds when it exists. */
  mkdir(path: string): Promise<void>;
  /** Copies a file within this storage, replacing the target; keeps the modification time where it can. */
  copyFile(from: string, to: string): Promise<void>;
  /** Renames within this storage; the target doesn't exist. Rejects with code EXDEV across devices. */
  rename(from: string, to: string): Promise<void>;
  /** Deletes permanently, folders with their contents. */
  remove(path: string): Promise<void>;
  /** Moves an item to the trash; false when it can't go to a trash here. */
  trash(path: string): Promise<boolean>;
  /** Sets the modification time in milliseconds without following links; absent where impossible. */
  setMtime?(path: string, ms: number): Promise<void>;
  /** Sets the permission bits selected by `mask`; absent where impossible. */
  chmod?(path: string, mode: number, mask: number): Promise<void>;
  /** Throws when the existing folders on the way to `path` leave `root` (symbolic links). */
  assertInside?(root: string, path: string): Promise<void>;
}

export interface CopyProgress {
  report(files: number, bytes: number): void;
  cancelled(): boolean;
}

export class CancelledError extends Error {
  constructor(what = "The operation") {
    super(`${what} was cancelled.`);
    this.name = "CancelledError";
  }
}

export interface OpsContext {
  /** The storage that serves `path`. */
  fsFor(path: string): OpsFs;
  /** The compared or approved folder that contains `path`, for symbolic link checks. */
  rootOf(path: string): string | undefined;
  /** Saves a file before it is replaced (backups), or does nothing. */
  backup(path: string): Promise<void>;
  /** Removes an item that is deleted or in the way: to the trash where possible, else as the host decides. */
  discard(path: string): Promise<void>;
  readonly progress: CopyProgress;
}

const isFolder = (stat: ItemStat) => stat.type === "folder";
const typeName = (stat: ItemStat) => (stat.type === "link" ? "symbolic link" : stat.type === "other" ? "special file" : stat.type);

/** Rejects when writing `path` would follow a symbolic link out of its compared folder. */
async function checkWritable(ctx: OpsContext, path: string): Promise<void> {
  const fs = ctx.fsFor(path);
  const root = ctx.rootOf(path);
  if (fs.assertInside && root) await fs.assertInside(root, dirname(path));
}

/** Counts copied files for progress reports. */
class Counter {
  files = 0;
  bytes = 0;
  constructor(private readonly progress: CopyProgress) {}
  add(bytes: number): void {
    this.files++;
    this.bytes += bytes;
    this.progress.report(this.files, this.bytes);
  }
  check(): void {
    if (this.progress.cancelled()) throw new CancelledError();
  }
}

/** Copy to Right/Left/Side and Copy to Folder. */
export async function copyItem(ctx: OpsContext, from: string, to: string): Promise<void> {
  await checkWritable(ctx, to);
  await copyTree(ctx, from, to, new Counter(ctx.progress), true);
}

async function copyTree(ctx: OpsContext, from: string, to: string, count: Counter, top: boolean): Promise<void> {
  count.check();
  const src = ctx.fsFor(from), dst = ctx.fsFor(to);
  const entry = await src.lstat(from);
  if (!entry) throw new Error(`${from} doesn't exist anymore.`);
  const kind = entry.type === "link" ? entry.target : entry.type;
  let existing = await dst.lstat(to);
  if (existing?.type === "link") throw new Error(`${to} is a symbolic link, which CompareCraft doesn't copy over.`);
  if (kind === "folder") {
    // Following linked folders could copy without end; the desktop app doesn't copy them either.
    if (entry.type === "link") throw new Error(`${from} is a symbolic link to a folder, which CompareCraft doesn't copy.`);
    if (existing && !isFolder(existing)) {
      await ctx.discard(to);
      existing = undefined;
    }
    if (!existing) await dst.mkdir(to);
    for (const name of await src.list(from)) await copyTree(ctx, joinPath(from, name), joinPath(to, name), count, false);
    return;
  }
  if (kind !== "file") throw new Error(`${from} is a ${entry.type === "link" ? "broken symbolic link" : typeName(entry)}, which CompareCraft doesn't copy.`);
  if (existing && isFolder(existing)) await ctx.discard(to);
  else if (existing && existing.type !== "file") throw new Error(`${to} is a ${typeName(existing)}, which CompareCraft doesn't replace.`);
  else if (existing && top) await ctx.backup(to);
  await dst.mkdir(dirname(to));
  if (src === dst) {
    await src.copyFile(from, to);
  } else {
    await dst.writeFile(to, await src.readFile(from));
    if (entry.mtime !== null && dst.setMtime) await dst.setMtime(to, entry.mtime);
  }
  count.add(entry.size);
}

/** Move to Side and Move to Folder: renames where possible, merging into an existing folder like the desktop app. */
export async function moveItem(ctx: OpsContext, from: string, to: string): Promise<void> {
  const root = ctx.rootOf(from);
  const srcFs = ctx.fsFor(from);
  if (srcFs.assertInside && root) await srcFs.assertInside(root, dirname(from));
  await checkWritable(ctx, to);
  await moveTree(ctx, from, to, new Counter(ctx.progress), true);
}

const crossDevice = (error: unknown) => error instanceof Error && "code" in error && error.code === "EXDEV";

async function moveTree(ctx: OpsContext, from: string, to: string, count: Counter, top: boolean): Promise<void> {
  count.check();
  const src = ctx.fsFor(from), dst = ctx.fsFor(to);
  const entry = await src.lstat(from);
  if (!entry) throw new Error(`${from} doesn't exist anymore.`);
  const existing = await dst.lstat(to);
  if (existing?.type === "link") throw new Error(`${to} is a symbolic link, which CompareCraft doesn't move over.`);
  // A link to a folder isn't merged into a folder (copyTree doesn't copy one either), nor does it replace one.
  if (existing && isFolder(existing) && entry.type === "link" && entry.target === "folder") {
    throw new Error(`${from} is a symbolic link to a folder, which CompareCraft doesn't move onto the folder ${to}.`);
  }
  if (existing && isFolder(existing) !== isFolder(entry)) await ctx.discard(to);
  else if (existing && isFolder(entry)) {
    for (const name of await src.list(from)) await moveTree(ctx, joinPath(from, name), joinPath(to, name), count, false);
    if ((await src.list(from)).length) throw new Error(`${from} isn't empty after moving its contents.`);
    await src.remove(from);
    return;
  } else if (existing) {
    if (existing.type !== "file") throw new Error(`${to} is a ${typeName(existing)}, which CompareCraft doesn't replace.`);
    if (top) await ctx.backup(to);
    await dst.remove(to);
  }
  await dst.mkdir(dirname(to));
  if (src === dst) {
    try {
      await src.rename(from, to);
      count.add(entry.size);
      return;
    } catch (error) {
      if (!crossDevice(error)) throw error;
    }
  }
  await copyTree(ctx, from, to, count, false);
  await src.remove(from);
}

/** Delete: to the trash where possible (see the host's `discard`). */
export async function deleteItem(ctx: OpsContext, path: string): Promise<void> {
  await checkWritable(ctx, path);
  if (!(await ctx.fsFor(path).lstat(path))) throw new Error(`${path} doesn't exist anymore.`);
  await ctx.discard(path);
}

/** Rename within the same folder; a change of letter case alone renames the item itself. */
export async function renameItem(ctx: OpsContext, from: string, to: string): Promise<void> {
  const fs = ctx.fsFor(from);
  await checkWritable(ctx, from);
  if (!(await fs.lstat(from))) throw new Error(`${from} doesn't exist anymore.`);
  if (await fs.lstat(to)) {
    // On a case-insensitive file system the new name can find the item itself.
    const names = await fs.list(dirname(to));
    const caseOnly = basename(from).toLowerCase() === basename(to).toLowerCase() && !names.includes(basename(to));
    if (!caseOnly) throw new Error(`${basename(to)} already exists.`);
  }
  await fs.rename(from, to);
}

/** New Folder. */
export async function makeFolder(ctx: OpsContext, path: string): Promise<void> {
  await checkWritable(ctx, path);
  const existing = await ctx.fsFor(path).lstat(path);
  if (existing && !isFolder(existing)) throw new Error(`${basename(path)} already exists.`);
  await ctx.fsFor(path).mkdir(path);
}

/** Touch: a time, or the time of the item's counterpart (`from`), optionally for folder contents too. */
export async function touchItem(ctx: OpsContext, path: string, at: { time: number } | { from: string }, recursive: boolean): Promise<void> {
  const fs = ctx.fsFor(path);
  if (!fs.setMtime) throw new Error("Changing modification times isn't available for these files.");
  await checkWritable(ctx, path);
  if ("time" in at) await touchAt(fs, path, at.time, recursive);
  else await touchFrom(ctx.fsFor(at.from), at.from, fs, path, recursive);
}

async function touchAt(fs: OpsFs, path: string, ms: number, recursive: boolean): Promise<void> {
  const stat = await fs.lstat(path);
  if (!stat) throw new Error(`${path} doesn't exist anymore.`);
  if (recursive && isFolder(stat)) for (const name of await fs.list(path)) await touchAt(fs, joinPath(path, name), ms, true);
  await fs.setMtime!(path, ms);
}

async function touchFrom(srcFs: OpsFs, src: string, fs: OpsFs, path: string, recursive: boolean): Promise<void> {
  const [source, target] = [await srcFs.lstat(src), await fs.lstat(path)];
  if (!target) throw new Error(`${path} doesn't exist anymore.`);
  if (!source || source.mtime === null) throw new Error(`${src} has no modification time to copy.`);
  if (recursive && isFolder(target) && isFolder(source)) {
    const sourceNames = new Set(await srcFs.list(src));
    for (const name of await fs.list(path)) if (sourceNames.has(name)) await touchFrom(srcFs, joinPath(src, name), fs, joinPath(path, name), true);
  }
  await fs.setMtime!(path, source.mtime);
}

/** Attributes: permission bits (Windows: the read-only attribute). */
export async function changeMode(ctx: OpsContext, path: string, mode: number, mask: number): Promise<void> {
  const fs = ctx.fsFor(path);
  if (!fs.chmod) throw new Error("Changing attributes isn't available for these files.");
  await checkWritable(ctx, path);
  const stat = await fs.lstat(path);
  if (!stat) throw new Error(`${path} doesn't exist anymore.`);
  // Changing a link's permissions would change what it points to.
  if (stat.type === "link") throw new Error(`${basename(path)} is a symbolic link; change the attributes of what it points to instead.`);
  await fs.chmod(path, mode, mask);
}

/** Copies `path` to `backup` (the desktop app's backups before a file is replaced). */
export async function saveBackup(fs: OpsFs, path: string, backup: string): Promise<void> {
  const existing = await fs.lstat(backup);
  if (existing && existing.type !== "file") throw new Error(`The backup ${backup} would replace a ${typeName(existing)}.`);
  await fs.mkdir(dirname(backup));
  await fs.copyFile(path, backup);
}
