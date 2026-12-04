/**
 * Folder comparison without the helper (VS Code for the Web, platforms without a bundled helper): each side is
 * listed through VS Code's file system API as the engine's snapshot JSON, and the WebAssembly engine compares,
 * plans, merges and snapshots the listed trees (`folder.*Tree*` methods). Contents are compared here, per item
 * pair, and handed to the engine as `quick` verdicts. Browser-safe.
 */
import { UnavailableError } from "./errors";
import { CancelledError, type CopyProgress } from "./folderActions";
import type { FileAccess } from "./fileAccess";
import { joinPath } from "./paths";

export interface TreeEntry {
  readonly rel: string;
  readonly dir: boolean;
  readonly size: number;
  readonly modified: number | null;
  readonly crc?: number;
}

/** A listed folder in the snapshot file format (`src-tauri/src/snapshot.rs`). */
export interface FolderTree {
  readonly format: "comparecraft-snapshot";
  readonly version: 1;
  readonly root: string;
  readonly created: number;
  readonly entries: TreeEntry[];
}

export interface TreeLimits {
  readonly maxFiles: number;
  /** Folder levels; linked folders of some file systems would otherwise repeat without end. */
  readonly maxDepth: number;
}

export const TREE_LIMITS: TreeLimits = { maxFiles: 20_000, maxDepth: 64 };

/** Folder options the engine can't honor on listed trees: no .gitignore reader, no CRCs to find moved files by. */
export const TREE_UNSUPPORTED_OPTIONS = ["respectGitignore", "detectMoves"] as const;

/** `quick` verdict codes (`src-tauri/src/quick.rs`). */
const BINARY_SAME = 1, BINARY_DIFFERENT = 11, RULES_DIFFERENT = 13;
/** Rules-based comparisons of larger files only check for identical bytes, as on disk. */
const RULES_MAX_BYTES = 32 << 20;
const CONCURRENT = 16;

/** Runs `work` over `items`, `CONCURRENT` at a time, in order. */
async function inBatches<T, R>(items: readonly T[], progress: CopyProgress, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let start = 0; start < items.length; start += CONCURRENT) {
    if (progress.cancelled()) throw new CancelledError("Reading the folders");
    out.push(...await Promise.all(items.slice(start, start + CONCURRENT).map(work)));
  }
  return out;
}

/** Lists `root` (its sizes and modification times; `crc` adds CRC-32s, which reads every file). */
export async function listTree(files: FileAccess, root: string, progress: CopyProgress, created: number,
  options: { crc?: boolean; limits?: TreeLimits } = {}): Promise<FolderTree> {
  const limits = options.limits ?? TREE_LIMITS;
  const entries: TreeEntry[] = [];
  const counts = { files: 0, bytes: 0 };
  let level: [string, string][] = [[root, ""]];
  for (let depth = 0; level.length; depth++) {
    if (depth > limits.maxDepth) throw new UnavailableError(`${root} has folders more than ${limits.maxDepth} levels deep (linked folders?), so CompareCraft doesn't compare it here.`);
    const next: [string, string][] = [];
    const listed = await inBatches(level, progress, async ([folder, rel]) => ({ folder, rel, items: await files.list(folder) }));
    for (const { folder, rel, items } of listed) {
      const children = items.filter(([, type]) => type !== "other").map(([name, type]) => ({ name, type, path: joinPath(folder, name), rel: rel ? `${rel}/${name}` : name }));
      const stats = await inBatches(children, progress, async child => ({ child, info: await files.stat(child.path) }));
      for (const { child, info } of stats) {
        // Items removed while listing are left out.
        if (!info || info.type === "other") continue;
        if (info.type === "folder") {
          entries.push({ rel: child.rel, dir: true, size: 0, modified: info.mtime });
          next.push([child.path, child.rel]);
          continue;
        }
        if (++counts.files > limits.maxFiles) {
          throw new UnavailableError(`This folder comparison has more than ${limits.maxFiles} files, the most CompareCraft lists without its helper. Compare a smaller folder.`);
        }
        counts.bytes += info.size;
        entries.push({ rel: child.rel, dir: false, size: info.size, modified: info.mtime,
          ...(options.crc ? { crc: crc32(await files.readFile(child.path)) } : {}) });
        progress.report(counts.files, counts.bytes);
      }
    }
    level = next;
  }
  return { format: "comparecraft-snapshot", version: 1, root, created, entries };
}

/** `tree` with the items at `rels` (and below) listed again. */
export async function refreshTree(files: FileAccess, tree: FolderTree, rels: readonly string[], progress: CopyProgress): Promise<FolderTree> {
  const below = (rel: string, item: string) => item === rel || item.startsWith(`${rel}/`);
  let entries = tree.entries.filter(entry => !rels.some(rel => below(rel, entry.rel)));
  for (const rel of rels) {
    const path = joinPath(tree.root, rel);
    const info = await files.stat(path);
    if (!info || info.type === "other") continue;
    if (info.type === "file") {
      entries.push({ rel, dir: false, size: info.size, modified: info.mtime });
      continue;
    }
    entries.push({ rel, dir: true, size: 0, modified: info.mtime });
    const sub = await listTree(files, path, progress, tree.created);
    entries = entries.concat(sub.entries.map(entry => ({ ...entry, rel: `${rel}/${entry.rel}` })));
  }
  return { ...tree, entries };
}

const equalBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index]);

/**
 * Contents compared for the file pairs the engine will compare (same relative path; same name without folder
 * structure when the name is unique on each side), by the left item's path. `rules` is the engine's
 * `quick.compareData` rules verdict. Size and time criteria need none.
 */
export async function pairVerdicts(files: FileAccess, left: FolderTree, right: FolderTree, criteria: string,
  options: { ignoreCase?: boolean; flatten?: boolean; rels?: readonly string[] }, rules: (a: Uint8Array, b: Uint8Array) => number,
  progress: CopyProgress): Promise<Record<string, number>> {
  if (!["crc", "binary", "rules"].includes(criteria)) return {};
  const key = (rel: string) => (options.ignoreCase ? rel.toLowerCase() : rel);
  const name = (rel: string) => key(rel.slice(rel.lastIndexOf("/") + 1));
  const rightFiles = right.entries.filter(entry => !entry.dir);
  const byRel = new Map(rightFiles.map(entry => [key(entry.rel), entry]));
  const byName = new Map<string, TreeEntry[]>();
  for (const entry of rightFiles) byName.set(name(entry.rel), [...(byName.get(name(entry.rel)) ?? []), entry]);
  const leftNames = new Map<string, number>();
  for (const entry of left.entries) if (!entry.dir) leftNames.set(name(entry.rel), (leftNames.get(name(entry.rel)) ?? 0) + 1);
  const pairs: [TreeEntry, TreeEntry][] = [];
  for (const entry of left.entries) {
    if (entry.dir || (options.rels && !options.rels.some(rel => entry.rel === rel || entry.rel.startsWith(`${rel}/`)))) continue;
    const same = byRel.get(key(entry.rel));
    const named = byName.get(name(entry.rel));
    const other = same ?? (options.flatten && named?.length === 1 && leftNames.get(name(entry.rel)) === 1 ? named[0] : undefined);
    if (other) pairs.push([entry, other]);
  }
  const verdicts: Record<string, number> = {};
  let done = 0;
  await inBatches(pairs, progress, async ([a, b]) => {
    verdicts[a.rel] = await pairVerdict(files, joinPath(left.root, a.rel), joinPath(right.root, b.rel), a, b, criteria, rules);
    progress.report(++done, 0);
  });
  return verdicts;
}

async function pairVerdict(files: FileAccess, a: string, b: string, ea: TreeEntry, eb: TreeEntry, criteria: string,
  rules: (a: Uint8Array, b: Uint8Array) => number): Promise<number> {
  if (criteria !== "rules" && ea.size !== eb.size) return BINARY_DIFFERENT;
  const large = ea.size > RULES_MAX_BYTES || eb.size > RULES_MAX_BYTES;
  if (criteria === "rules" && large && ea.size !== eb.size) return RULES_DIFFERENT;
  const [x, y] = await Promise.all([files.readFile(a), files.readFile(b)]);
  if (criteria !== "rules") return equalBytes(x, y) ? BINARY_SAME : BINARY_DIFFERENT;
  if (large) return equalBytes(x, y) ? BINARY_SAME : RULES_DIFFERENT;
  return rules(x, y);
}

/** Sync plans of listed trees name the folders `/@left` and `/@right` (`TREE_ROOTS` in protocol.rs). */
export function placePlan<T extends { from?: string; to: string }>(actions: readonly T[], left: string, right: string): T[] {
  const place = (file: string) => {
    for (const [prefix, root] of [["/@left", left], ["/@right", right]] as const) {
      if (file === prefix) return root;
      if (file.startsWith(`${prefix}/`)) return joinPath(root, file.slice(prefix.length + 1));
    }
    throw new Error(`Unexpected sync plan path: ${file}`);
  };
  return actions.map(action => ({ ...action, to: place(action.to), ...(action.from !== undefined ? { from: place(action.from) } : {}) }));
}

let table: Uint32Array | undefined;

/** CRC-32 (IEEE), as the engine's `crc32fast`. */
export function crc32(data: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of data) crc = table[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
