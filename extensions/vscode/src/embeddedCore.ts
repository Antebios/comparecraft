import type { SessionMachine } from "./sessionMachines";
import type { SideInput } from "./contracts";
import { toBase64, type FileAccess } from "./fileAccess";
import { CancelledError } from "./folderActions";
import { basename, dirname, extname, fileUrlToPath, isAbsolutePath, isUriString, joinPath, pathKey, samePath, withinFolder } from "./paths";

export { pathKey } from "./paths";

/** Same cap as the desktop `read_bytes` command. */
export const MAX_READ_BYTES = 4 << 20;
/** Pictures are sent to the webview whole as data URLs. */
export const MAX_DATA_URL_BYTES = 64 << 20;

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", jpe: "image/jpeg", jfif: "image/jpeg", gif: "image/gif",
  bmp: "image/bmp", dib: "image/bmp", webp: "image/webp", ico: "image/x-icon", svg: "image/svg+xml", avif: "image/avif"
};

/** Reads up to 4 MB at `offset` as base64, like the desktop `read_bytes` command. */
export async function readBytes(files: FileAccess, file: string, offset: number, len: number): Promise<string> {
  return toBase64(await files.read(file, offset, Math.min(len, MAX_READ_BYTES)));
}

/** Returns a picture as a data URL using the desktop's extension-to-MIME map. */
export async function readDataUrl(files: FileAccess, file: string, limit = MAX_DATA_URL_BYTES): Promise<{ url: string; size: number }> {
  const info = await files.stat(file);
  if (!info) throw new Error(`${file} was not found.`);
  if (info.type !== "file") throw new Error(`${file} is not a file.`);
  if (info.size > limit) throw new Error(`${basename(file)} is too large to show in VS Code (${info.size} bytes; the limit is ${limit}).`);
  const bytes = await files.readFile(file);
  const mime = MIME[extname(file).slice(1).toLowerCase()] ?? "application/octet-stream";
  return { url: `data:${mime};base64,${toBase64(bytes)}`, size: bytes.length };
}

/** Read-only views the embedded panel shows from files. */
export const FILE_VIEWS = ["hex", "table", "picture", "patch"] as const;
export type FileView = typeof FILE_VIEWS[number];
export const isFileView = (kind: unknown): kind is FileView => FILE_VIEWS.includes(kind as FileView);

/**
 * Picks the view for two files like the desktop's automatic choice: the type of the first file
 * that exists. Returns undefined for text (and folders), which keep the editable text comparison.
 */
export function pairViewKind(infos: readonly { exists: boolean; isDir: boolean; kind: string }[]): "hex" | "table" | "picture" | undefined {
  if (infos.some(info => info.isDir)) return undefined;
  const kind = infos.find(info => info.exists)?.kind;
  return kind === "hex" || kind === "table" || kind === "picture" ? kind : undefined;
}

export const FOLDER_METHODS = ["folder.compare", "folder.compareItems", "file.quickCompare"] as const;

/** Folder option fields accepted by helpers from v0.5.0 and earlier, which don't advertise `folderOptions`. */
export const LEGACY_FOLDER_OPTIONS: readonly string[] = [
  "criteria", "timeToleranceSecs", "include", "exclude", "includeFolders", "otherFilters", "excludeHidden",
  "flatten", "ignoreDst", "ignoreTz", "ignoreCaseNames", "followSymlinks", "dotNamesFirst", "align",
];

/**
 * Folder options the helper accepts: its advertised `folderOptions`, or the v0.5.0 list.
 * Older helpers reject unknown fields, so options they don't know are dropped and reported.
 */
export function supportedFolderOptions(options: Record<string, unknown>, advertised: readonly string[] | undefined): { options: Record<string, unknown>; dropped: string[] } {
  const known = new Set(Array.isArray(advertised) ? advertised : LEGACY_FOLDER_OPTIONS);
  const kept: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(options)) {
    if (known.has(key)) kept[key] = value;
    else dropped.push(key);
  }
  return { options: kept, dropped };
}

/** Folder Session Settings fields the webview offers; those the helper doesn't accept are shown disabled. */
export const WEBVIEW_FOLDER_OPTIONS = ["respectGitignore", "detectMoves"] as const;

export function unsupportedFolderOptions(advertised: readonly string[] | undefined): string[] {
  return supportedFolderOptions(Object.fromEntries(WEBVIEW_FOLDER_OPTIONS.map(key => [key, true])), advertised).dropped;
}

/** Folder snapshots (`.ccsnap`) stand in for the folders they record as sides of folder panels. */
export const isSnapshotPath = (file: string): boolean => /\.ccsnap$/i.test(basename(file));

/** Panels of folders: comparisons, syncs and merges. */
export type FolderKind = "folder" | "sync" | "fmerge";
export const isFolderKind = (kind: unknown): kind is FolderKind => kind === "folder" || kind === "sync" || kind === "fmerge";

/** Initial state of an embedded text comparison; also the persisted webview state. */
export interface EmbeddedSpec {
  /**
   * Defaults to a two-sided text comparison. A merge has paths [current, incoming, base, result].
   * Hex, table and picture compare two files read-only; a patch shows one file. A folder sync is a folder
   * comparison that opens the Folder Sync dialog; a folder merge has paths [left, right, base, output].
   */
  readonly kind?: "text" | "merge" | FolderKind | FileView;
  readonly paths: string[];
  readonly titles: (string | null)[];
  readonly readOnly: boolean[];
  readonly options: Record<string, unknown>;
  /** Unsaved side text to restore over the loaded file, per side. */
  readonly restore?: [string[] | null, string[] | null];
  /** Unsaved merged text of a merge, kept only to offer it back when the panel closes. */
  readonly output?: string[] | null;
  readonly sessionId?: string;
  readonly sessionName?: string;
  readonly locked?: boolean;
}

export interface EmbeddedSessionRecord {
  id: string;
  name: string;
  kind: string;
  paths: string[];
  options: Record<string, unknown>;
  modified: number;
  saved: boolean;
  locked?: boolean;
  /** Where it was saved (see sessionMachines.ts); absent in sessions saved before machines were recorded. */
  machine?: SessionMachine;
}

export function readEmbeddedSessions(value: unknown): EmbeddedSessionRecord[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is EmbeddedSessionRecord => {
    if (!isRecord(item)) return false;
    return typeof item.id === "string" && typeof item.name === "string" && typeof item.kind === "string"
      && Array.isArray(item.paths) && item.paths.every(path => typeof path === "string")
      && isRecord(item.options) && typeof item.modified === "number" && Number.isFinite(item.modified)
      && typeof item.saved === "boolean" && (item.locked === undefined || typeof item.locked === "boolean");
  }).sort((a, b) => b.modified - a.modified);
}

export function requireEmbeddedSession(value: unknown): EmbeddedSessionRecord {
  const sessions = readEmbeddedSessions([value]);
  const session = sessions[0];
  if (!session) throw new Error("Invalid saved session.");
  if (session.saved && !session.name.trim()) throw new Error("A saved session needs a name.");
  return session;
}

export function upsertEmbeddedSession(value: unknown, input: unknown): EmbeddedSessionRecord[] {
  const sessions = readEmbeddedSessions(value);
  const session = requireEmbeddedSession(input);
  const byId = sessions.find(item => item.id === session.id);
  const byName = session.saved
    ? sessions.find(item => item.saved && item.name.toLowerCase() === session.name.toLowerCase())
    : undefined;
  const existing = byId ?? byName;
  if (byName?.locked && byName.id !== session.id) throw new Error(`The session “${byName.name}” is locked.`);
  if (byId?.locked) {
    const unlockOnly = session.locked === false && session.name === byId.name && session.kind === byId.kind
      && session.saved === byId.saved && samePaths(session.paths, byId.paths)
      && JSON.stringify(session.options) === JSON.stringify(byId.options);
    if (!unlockOnly) throw new Error(`The session “${byId.name}” is locked.`);
  }
  const replacement = existing ? { ...session, id: existing.id } : session;
  const next = sessions.filter(item => item.id !== replacement.id
    && !(replacement.saved && item.saved && item.name.toLowerCase() === replacement.name.toLowerCase())
    && !(!replacement.saved && !item.saved && item.kind === replacement.kind && samePaths(item.paths, replacement.paths)));
  next.push(replacement);
  next.sort((a, b) => b.modified - a.modified);
  let recent = 0;
  return next.filter(item => item.saved || ++recent <= 50);
}

export function deleteEmbeddedSession(value: unknown, id: string): EmbeddedSessionRecord[] {
  return readEmbeddedSessions(value).filter(session => session.id !== id);
}

function samePaths(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((path, index) => path === right[index]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Desktop `TextFile` shape returned to the shared UI for `load_text`. */
export interface TextFileResult {
  path: string;
  lines: string[];
  encoding: string;
  bom: boolean;
  eol: string;
  finalNewline: boolean;
  size: number;
  modified: number | null;
  binary: boolean;
  readOnly: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isLines = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");

/** Validates a spec from a webview or persisted state; throws on anything unexpected. */
export function parseSpec(value: unknown): EmbeddedSpec {
  if (!isObject(value)) throw new Error("Invalid embedded comparison state.");
  const { paths, titles = [], readOnly = [], options = {}, restore, kind = "text", output } = value;
  if (isFileView(kind)) return fileViewSpec(kind, paths, titles, options);
  if (isFolderKind(kind)) {
    // A merge has left, right, base (optional) and output folders; the others two sides.
    const count = kind === "fmerge" ? 4 : 2;
    if (!Array.isArray(paths) || paths.length !== count || !paths.every(item =>
      typeof item === "string" && (item === "" || isAbsolutePath(item))) || !paths.some(Boolean)) {
      throw new Error(kind === "fmerge" ? "Folder merges need left, right, base and output paths (absolute or empty)." : "Folder comparisons need two absolute sides and at least one folder.");
    }
    if (!Array.isArray(titles) || !titles.every(item => item === null || typeof item === "string")) throw new Error("Invalid comparison titles.");
    if (!isObject(options)) throw new Error("Invalid folder options.");
    if (restore !== undefined || output !== undefined) throw new Error("Folders cannot restore editor text.");
    const sessionId = value.sessionId, sessionName = value.sessionName, locked = value.locked;
    if (sessionId !== undefined && typeof sessionId !== "string") throw new Error("Invalid folder session identity.");
    if (sessionName !== undefined && typeof sessionName !== "string") throw new Error("Invalid folder session name.");
    if (locked !== undefined && typeof locked !== "boolean") throw new Error("Invalid folder session lock.");
    return { paths, titles, options, readOnly: paths.map(() => true), kind, ...(typeof sessionId === "string" ? { sessionId } : {}),
      ...(typeof sessionName === "string" ? { sessionName } : {}), ...(typeof locked === "boolean" ? { locked } : {}) };
  }
  if (kind !== "text" && kind !== "merge") throw new Error("Invalid embedded view kind.");
  const merge = kind === "merge";
  if (!Array.isArray(paths) || paths.length > (merge ? 4 : 2) || !paths.every(item => typeof item === "string" && (item === "" || isAbsolutePath(item)))) {
    throw new Error(merge ? "Embedded merges need up to four absolute file paths." : "Embedded comparisons need up to two absolute file paths.");
  }
  if (merge && (typeof paths[3] !== "string" || paths[3] === "")) throw new Error("An embedded merge needs a result file.");
  if (!Array.isArray(titles) || !titles.every(item => item === null || typeof item === "string")) throw new Error("Invalid comparison titles.");
  if (!Array.isArray(readOnly) || !readOnly.every(item => item === null || typeof item === "boolean")) throw new Error("Invalid read-only flags.");
  if (!isObject(options)) throw new Error("Invalid comparison options.");
  if (output !== undefined && output !== null && !isLines(output)) throw new Error("Invalid merged text.");
  if (merge && Array.isArray(options.content) && (options.content.length > 3 || !options.content.every(side => side === null || isLines(side)))) {
    throw new Error("Invalid merge side text.");
  }
  let restored: EmbeddedSpec["restore"];
  if (restore !== undefined && restore !== null) {
    if (!Array.isArray(restore) || restore.length !== 2 || !restore.every(side => side === null || isLines(side))) {
      throw new Error("Invalid restored comparison text.");
    }
    restored = [restore[0] as string[] | null, restore[1] as string[] | null];
  }
  return {
    ...(merge ? { kind: "merge" as const } : {}),
    paths: paths as string[], titles: titles as (string | null)[], readOnly: readOnly.map(item => item === true), options,
    ...(restored ? { restore: restored } : {}),
    ...(isLines(output) ? { output } : {})
  };
}

/** Read-only views keep only their files, titles and view options; nothing is ever written. */
function fileViewSpec(kind: FileView, paths: unknown, titles: unknown, options: unknown): EmbeddedSpec {
  const count = kind === "patch" ? 1 : 2;
  if (!Array.isArray(paths) || paths.length > count || !paths.every(item => typeof item === "string" && (item === "" || isAbsolutePath(item)))) {
    throw new Error(kind === "patch" ? "An embedded patch view needs one absolute file path." : `An embedded ${kind} comparison needs up to two absolute file paths.`);
  }
  if (kind === "patch" && !paths[0]) throw new Error("An embedded patch view needs one absolute file path.");
  if (!Array.isArray(titles) || !titles.every(item => item === null || typeof item === "string")) throw new Error("Invalid comparison titles.");
  if (!isObject(options)) throw new Error("Invalid comparison options.");
  return { kind, paths: paths as string[], titles: titles as (string | null)[], readOnly: paths.map(() => true), options };
}

/** Splits like the desktop loader: a trailing line break does not add an empty last line. */
export function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export function joinLines(lines: readonly string[], eol: "\n" | "\r\n", finalNewline: boolean): string {
  const text = lines.join(eol);
  return finalNewline && lines.length > 0 ? text + eol : text;
}

export function textFileFromBuffer(file: string, text: string, eol: "\n" | "\r\n", info: { size: number; modified: number | null; readOnly: boolean }): TextFileResult {
  return {
    path: file,
    lines: splitLines(text),
    encoding: "UTF-8",
    bom: false,
    eol: eol === "\r\n" ? "CRLF" : "LF",
    finalNewline: /(\r\n|\n|\r)$/.test(text),
    size: info.size,
    modified: info.modified,
    binary: false,
    readOnly: info.readOnly,
  };
}

export class ConflictError extends Error {
  constructor(file: string) {
    super(`${basename(file)} changed in VS Code or on disk after it was loaded into this comparison. Reload (F5) to compare against the current text before saving.`);
    this.name = "ConflictError";
  }
}

/**
 * Remembers the exact source text each comparison side was loaded from. A save is allowed only
 * while the document still has that text, so edits made elsewhere are never overwritten.
 */
export class DocumentGuard {
  private readonly baselines = new Map<string, { path: string; text: string }>();

  remember(file: string, text: string): void {
    this.baselines.set(pathKey(file), { path: file, text });
  }

  forget(file: string): void {
    this.baselines.delete(pathKey(file));
  }

  has(file: string): boolean {
    return this.baselines.has(pathKey(file));
  }

  /** Paths (as the view knows them) whose current text differs from the loaded baseline. */
  changed(file: string, current: string): string[] {
    const entry = this.baselines.get(pathKey(file));
    return entry && entry.text !== current ? [entry.path] : [];
  }

  /** Throws ConflictError when the document changed since load; unknown paths pass. */
  assertUnchanged(file: string, current: string): void {
    const entry = this.baselines.get(pathKey(file));
    if (entry && entry.text !== current) throw new ConflictError(file);
  }

  paths(): string[] {
    return [...this.baselines.values()].map(entry => entry.path);
  }
}

/** Desktop commands the embedded comparison deliberately does not provide. */
export function unsupportedCommand(command: string): Error {
  return new Error(`"${command}" is not available in the embedded comparison. Use CompareCraft: Open Desktop App for this feature.`);
}

/** A validated folder file operation (see `parseFolderActions`); the shared UI's desktop `Action`. */
export type FolderAction =
  | { readonly op: "copy" | "move"; readonly from: string; readonly to: string; readonly rel: string }
  | { readonly op: "delete"; readonly to: string; readonly rel: string }
  | { readonly op: "rename"; readonly from: string; readonly to: string; readonly rel: string }
  | { readonly op: "mkdir"; readonly to: string; readonly rel: string }
  | { readonly op: "touch"; readonly to: string; readonly rel: string; readonly time?: number; readonly from?: string; readonly recursive: boolean }
  | { readonly op: "chmod"; readonly to: string; readonly rel: string; readonly mode: number; readonly mask: number };

export interface ParsedFolderActions {
  readonly actions: FolderAction[];
  /** Copy and move targets outside the compared folders; the host asks before writing there. */
  readonly outside: string[];
}

/** A file or folder name: no separators, NUL, "." or "..". */
export const isValidName = (name: string): boolean => name.length > 0 && name !== "." && name !== ".." && !/[\\/\u0000]/.test(name);

const MAX_TIME = 8.64e15;

/**
 * Validates a folder panel's file operations (the desktop `execute_actions` request): every item a request
 * changes, reads from or deletes lies strictly inside one of the panel's compared folders (`roots`).
 * Copies and moves may also target other folders, which are returned in `outside` for the host to approve.
 * Renames stay in their folder; copies and moves never overlap their source.
 */
export function parseFolderActions(value: unknown, roots: readonly string[]): ParsedFolderActions {
  if (!Array.isArray(value)) throw new Error("Invalid file operations.");
  const compared = roots.filter(Boolean);
  const inside = (file: string) => compared.some(root => withinFolder(root, file));
  const outside: string[] = [];
  const actions = value.map((item): FolderAction => {
    const action = requireObject(item, "file operation");
    const rel = requireString(action.rel, "relative path");
    const to = requireAbsolute(action.to, "target");
    const own = (file: string, what: string) => {
      if (!inside(file)) throw new Error(`${rel || file}: the ${what} isn't inside the compared folders.`);
      return file;
    };
    switch (action.op) {
      case "copy":
      case "move": {
        const from = own(requireAbsolute(action.from, "source"), "source");
        if (samePath(from, to) || withinFolder(from, to) || withinFolder(to, from)) throw new Error(`${rel}: the source and target overlap.`);
        if (!inside(to)) outside.push(to);
        return { op: action.op, from, to, rel };
      }
      case "delete":
        return { op: "delete", to: own(to, "item"), rel };
      case "rename": {
        const from = own(requireAbsolute(action.from, "source"), "item");
        if (pathKey(dirname(from)) !== pathKey(dirname(to)) || !isValidName(basename(to))) throw new Error(`${rel}: a new name can't move the item to another folder.`);
        if (basename(from) === basename(to)) throw new Error(`${rel}: the name didn't change.`);
        return { op: "rename", from, to, rel };
      }
      case "mkdir":
        if (!isValidName(basename(to))) throw new Error(`Invalid folder name: ${basename(to)}`);
        return { op: "mkdir", to: own(to, "new folder"), rel };
      case "touch": {
        const recursive = action.recursive === true;
        if (action.from !== undefined) return { op: "touch", to: own(to, "item"), rel, from: own(requireAbsolute(action.from, "source"), "source"), recursive };
        if (typeof action.time !== "number" || !Number.isFinite(action.time) || Math.abs(action.time) > MAX_TIME) throw new Error(`${rel}: invalid time.`);
        return { op: "touch", to: own(to, "item"), rel, time: action.time, recursive };
      }
      case "chmod": {
        const bits = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0o7777;
        if (!bits(action.mode) || !bits(action.mask)) throw new Error(`${rel}: invalid permissions.`);
        return { op: "chmod", to: own(to, "item"), rel, mode: action.mode as number, mask: action.mask as number };
      }
      default:
        throw new Error(`Unknown file operation "${String(action.op)}".`);
    }
  });
  return { actions, outside };
}

/** Backup naming of the desktop app (`fileio::backup_path`). */
/** Folder Sync modes (`folder.planSync`). */
export const SYNC_MODES = ["update-right", "update-left", "update-both", "mirror-right", "mirror-left"] as const;

/** An action of a sync plan; `from` and `to` are absolute. */
export interface PlannedAction {
  readonly op: string;
  readonly from?: string;
  readonly to: string;
  readonly rel: string;
  readonly dir: boolean;
  readonly size: number;
}

/** Plans made on local copies of virtual folders name the copies; this names the folders they came from. */
export function mapPlanPaths<T extends PlannedAction>(actions: readonly T[], local: readonly string[], original: readonly string[]): T[] {
  const map = (file: string): string => {
    for (const [index, folder] of local.entries()) {
      const source = original[index];
      if (source === undefined || folder === source) continue;
      if (samePath(folder, file)) return source;
      if (withinFolder(folder, file)) return joinPath(source, file.slice(folder.replace(/[\\/]+$/, "").length + 1).split(/[\\/]/).join("/"));
    }
    return file;
  };
  return actions.map(action => ({ ...action, to: map(action.to), ...(action.from !== undefined ? { from: map(action.from) } : {}) }));
}

export type BackupKind = "nameTildeExt" | "nameExtTilde" | "nameExtBak" | "tildeNameExt" | "nameBak" | "nameBakExt" | "folder";
export const BACKUP_KINDS: readonly BackupKind[] = ["nameExtBak", "nameTildeExt", "nameExtTilde", "tildeNameExt", "nameBak", "nameBakExt", "folder"];

/**
 * Where a backup of `file` goes, as in the desktop app: for "abc.txt", nameTildeExt "abc~.txt", nameExtTilde
 * "abc.txt~", nameExtBak "abc.txt.bak" (the default), tildeNameExt "~abc.txt", nameBak "abc.bak", nameBakExt
 * "abc.bak.txt", and folder: `dir`/"abc.txt". A relative `dir` is resolved against the file's folder; an absolute
 * one is used as it is (file-system paths only).
 */
export function backupPath(file: string, kind: string, dir?: string | null): string {
  const name = basename(file);
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1) : undefined;
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const parent = dirname(file);
  const sibling = (base: string) => joinPath(parent, base);
  switch (kind) {
    case "nameTildeExt":
      return sibling(ext !== undefined ? `${stem}~.${ext}` : `${name}~`);
    case "nameExtTilde":
      return sibling(`${name}~`);
    case "tildeNameExt":
      return sibling(`~${name}`);
    case "nameBak":
      return sibling(`${stem}.bak`);
    case "nameBakExt":
      return sibling(ext !== undefined ? `${stem}.bak.${ext}` : `${name}.bak`);
    case "folder": {
      const folder = dir?.trim();
      if (!folder) return sibling(`${name}.bak`);
      if (isAbsolutePath(folder)) {
        if (isUriString(file) || isUriString(folder)) throw new Error("Backup folders for these files must be relative to the file's folder.");
        return joinPath(folder, name);
      }
      const parts = folder.split(/[\\/]+/).filter(Boolean);
      if (parts.some(part => part === "." || part === "..")) throw new Error(`The backup folder "${folder}" must not contain "." or "..".`);
      return joinPath(joinPath(parent, parts.join("/")), name);
    }
    default:
      return sibling(`${name}.bak`);
  }
}

/**
 * A panel's local copies of virtual folders. Jobs that make or read them run one at a time, because a new
 * copy replaces the folders another job reads. Closing the panel refuses new and waiting jobs, tells the
 * running one to stop (`closed`), and removes the copies once no job uses them, so none is left behind.
 */
export class CopyLease {
  private jobs: Promise<unknown> = Promise.resolve();
  private released: Promise<void> | undefined;

  constructor(private readonly release: () => Promise<void>) {}

  /** True once the panel closed; a copy in progress stops at its next check. */
  get closed(): boolean {
    return this.released !== undefined;
  }

  /** Runs `job` after the earlier ones; rejects with `CancelledError` once the panel has closed. */
  run<T>(job: () => Promise<T>): Promise<T> {
    const turn = this.jobs.then(() => {
      if (this.closed) throw new CancelledError("The comparison");
      return job();
    });
    this.jobs = turn.catch(() => undefined);
    return turn;
  }

  /** Removes the copies after the running job ends; later calls return the same promise. */
  close(): Promise<void> {
    this.released ??= this.jobs.then(() => this.release());
    return this.released;
  }
}

/** Converts Tauri dialog filters to VS Code's `{ name: extensions }` form. */
export function dialogFilters(value: unknown): Record<string, string[]> | undefined {
  if (!Array.isArray(value)) return undefined;
  const filters: Record<string, string[]> = {};
  for (const filter of value) {
    if (isObject(filter) && typeof filter.name === "string" && isLines(filter.extensions)) filters[filter.name] = filter.extensions;
  }
  return Object.keys(filters).length ? filters : undefined;
}

export function requireString(value: unknown, name: string): string {
  if (typeof value !== "string") throw new Error(`Invalid ${name}.`);
  return value;
}

/** Most items accepted from one drag and drop. */
export const MAX_DROP_ITEMS = 16;

/**
 * Paths of URIs dropped on a webview (from the VS Code Explorer or editor tabs): file-system paths for
 * `file:` URIs where `native` (Node extension hosts), URI strings for other providers. The webview runs in
 * the VS Code window, so in a remote window it reports files of the remote host as
 * `vscode-remote://<remoteName>+<host>/path`; those become paths on this (remote) extension host.
 */
export function dropPaths(value: unknown, options: { native?: boolean; remoteName?: string } = { native: true }): string[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_DROP_ITEMS || !value.every(item => typeof item === "string" && item.length <= 8192)) {
    throw new Error("Invalid dropped items.");
  }
  return value.map((uri: string) => {
    let url: URL;
    try {
      url = new URL(uri);
    } catch {
      throw new Error(`Invalid dropped item: ${uri}`);
    }
    const scheme = url.protocol.slice(0, -1).toLowerCase();
    if (scheme === "untitled") throw new Error("Untitled documents can't be dropped; use Select Text as Left or Compare with Clipboard.");
    let file = uri;
    if (scheme === "vscode-remote") {
      const authority = decodeURIComponent(url.host);
      if (!options.remoteName || authority.split("+")[0] !== options.remoteName) throw new Error("Only files of this window's host can be dropped.");
      file = fileUrlToPath(`file://${url.pathname}`);
    } else if (scheme === "file" && options.native) {
      file = fileUrlToPath(uri);
    } else if (!url.pathname && !url.host) {
      throw new Error(`Invalid dropped item: ${uri}`);
    }
    if (!isAbsolutePath(file)) throw new Error(`Invalid dropped item: ${uri}`);
    return file;
  });
}

/** An absolute file-system path or a URI string (see `paths.ts`). */
export function requireAbsolute(value: unknown, name = "path"): string {
  const file = requireString(value, name);
  if (!isAbsolutePath(file)) throw new Error(`The ${name} must be absolute: ${file}`);
  return file;
}

export function requireLines(value: unknown, name: string): string[] {
  if (!isLines(value)) throw new Error(`Invalid ${name}.`);
  return value;
}

export function requireObject(value: unknown, name: string): Record<string, unknown> {
  if (!isObject(value)) throw new Error(`Invalid ${name}.`);
  return value;
}

/** Panel title: the side names, or one name when both sides show the same file. */
export function titleOf(spec: EmbeddedSpec): string {
  if (spec.kind === "merge") return `Merge: ${basename(spec.paths[3] ?? "") || "result"}`;
  if (spec.kind === "fmerge") {
    const [left, right] = [0, 1].map(side => spec.titles[side] || (spec.paths[side] ? basename(spec.paths[side]!) : "Untitled"));
    return `Folder Merge: ${left} ↔ ${right}`;
  }
  if (spec.kind === "patch") return `Patch: ${spec.titles[0] || basename(spec.paths[0] ?? "") || "Untitled"}`;
  const names = [0, 1].map(side => spec.titles[side] || (spec.paths[side] ? basename(spec.paths[side]!) : "Untitled"));
  const pair = names[0] === names[1] ? names[0]! : `${names[0]} ↔ ${names[1]}`;
  const prefix = { hex: "Hex", table: "Table", picture: "Picture", folder: "Folder", sync: "Sync" }[spec.kind as string];
  return prefix ? `${prefix}: ${pair}` : pair;
}

type Input = SideInput;

/**
 * Converts controller inputs to an embedded spec. Editable files stay live documents; read-only
 * files (for example "saved on disk") and in-memory text become read-only content sides.
 * Four inputs are a merge: three read-only sides (current, incoming, base) and the result file.
 */
export async function specFromInputs(inputs: readonly Input[], loadDisk: (file: string) => Promise<string[]>): Promise<EmbeddedSpec> {
  if (inputs.length === 4) return mergeSpec(inputs, loadDisk);
  if (inputs.length !== 2) throw new Error("Embedded comparisons have two sides, or four inputs for a merge.");
  const paths: string[] = [], titles: (string | null)[] = [], readOnly: boolean[] = [], content: (string[] | null)[] = [];
  for (const input of inputs) {
    if (input.kind === "path" && !input.readOnly) {
      if (!isAbsolutePath(input.path)) throw new Error(`The path must be absolute: ${input.path}`);
      paths.push(input.path);
      titles.push(input.title ?? null);
      readOnly.push(false);
      content.push(null);
    } else {
      paths.push("");
      titles.push(input.title ?? (input.kind === "path" ? `${basename(input.path)} (read-only)` : input.name));
      readOnly.push(true);
      content.push(input.kind === "path" ? await loadDisk(input.path)
        : splitLines(typeof input.content === "string" ? input.content : new TextDecoder().decode(input.content)));
    }
  }
  return { paths, titles, readOnly, options: content.some(Boolean) ? { content } : {} };
}

async function mergeSpec(inputs: readonly Input[], loadDisk: (file: string) => Promise<string[]>): Promise<EmbeddedSpec> {
  const result = inputs[3]!;
  if (result.kind !== "path" || result.readOnly || !isAbsolutePath(result.path)) throw new Error("An embedded merge needs a writable result file.");
  const paths: string[] = [], titles: (string | null)[] = [], readOnly: boolean[] = [], content: string[][] = [];
  for (const input of inputs.slice(0, 3)) {
    paths.push("");
    titles.push(input.title ?? (input.kind === "path" ? basename(input.path) : input.name));
    readOnly.push(true);
    content.push(input.kind === "path" ? await loadDisk(input.path)
      : splitLines(typeof input.content === "string" ? input.content : new TextDecoder().decode(input.content)));
  }
  paths.push(result.path);
  titles.push(result.title ?? null);
  readOnly.push(false);
  return { kind: "merge", paths, titles, readOnly, options: { content } };
}

const escapeText = (text: string) => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

/** The report as a page without scripts: its HTML under a strict content security policy, or plain text. */
export function reportPage(report: { readonly content: string; readonly html: boolean; readonly title: string }): string {
  // Custom report style sheets (https) and inlined pictures still load; nothing else does.
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline' https:; font-src data: https:;">`;
  if (!report.html) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8">${csp}<title>${escapeText(report.title)}</title></head>`
      + `<body><pre style="white-space: pre-wrap; font-family: var(--vscode-editor-font-family)">${escapeText(report.content)}</pre></body></html>`;
  }
  const head = /<head(\s[^>]*)?>/i.exec(report.content);
  if (!head) return `${csp}${report.content}`;
  const end = head.index + head[0].length;
  return `${report.content.slice(0, end)}${csp}${report.content.slice(end)}`;
}

/** An external tool (`comparecraft.externalTools`). */
export interface ExternalTool {
  readonly name: string;
  readonly command: string;
}

/** The valid tools of a `comparecraft.externalTools` value. */
export function readExternalTools(value: unknown): ExternalTool[] {
  return Array.isArray(value) ? value.filter((tool): tool is ExternalTool =>
    isObject(tool) && typeof tool.name === "string" && tool.name.trim() !== "" && typeof tool.command === "string" && tool.command.trim() !== "") : [];
}

/** Splits a command line into words; double or single quotes group words (as the desktop app's Open With). */
export function shellWords(command: string): string[] {
  const out: string[] = [];
  const word = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = word.exec(command))) out.push(match[1] ?? match[2] ?? match[3]!);
  return out;
}

/** The program and arguments of a tool for these files: `%1`/`%2` are the left/right file, `%F` all files. */
export function toolCommand(command: string, left: string, right: string, files: readonly string[]): string[] {
  return shellWords(command).flatMap(word => (word === "%F" ? [...files] : [word.replaceAll("%1", left).replaceAll("%2", right).replaceAll("%F", files.join(" "))]));
}

/** The files a report request (`make_report`) names: a pair's sides, or the selected files' sides. */
export function reportFiles(request: Record<string, unknown>): string[] {
  const named = (file: unknown): file is string => typeof file === "string" && file !== "";
  if (request.type === "pair") return [request.left, request.right].filter(named);
  if (request.type === "files" && Array.isArray(request.files)) {
    return request.files.flatMap(item => (Array.isArray(item) ? [item[1], item[2]].filter(named) : []));
  }
  return [];
}

/** What reports made without the helper leave out: they can't read the disk behind a folder report. */
export function reportOmissions(request: Record<string, unknown>, spec: Record<string, unknown>): string[] {
  if (request.type !== "folder" || !Array.isArray(spec.options)) return [];
  const options = new Set(spec.options);
  return ([["include-file-links", "links to file reports"], ["column-crc", "CRCs"], ["column-attributes", "attributes"]] as const)
    .filter(([option]) => options.has(option)).map(([, what]) => what);
}
