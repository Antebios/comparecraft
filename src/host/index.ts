// Platform boundary for the shared UI. Desktop registers the Tauri host (./tauri.ts); the VS Code
// webview registers a postMessage host. Only type imports from @tauri-apps are allowed here so a
// webview bundle never pulls in Tauri runtime code.
import type * as Core from "@tauri-apps/api/core";
import type * as Event from "@tauri-apps/api/event";
import type * as Clipboard from "@tauri-apps/plugin-clipboard-manager";
import type * as Dialog from "@tauri-apps/plugin-dialog";
import type * as Opener from "@tauri-apps/plugin-opener";

export interface CloseRequest {
  preventDefault(): void;
}

export interface HostWindow {
  close(): Promise<void>;
  onCloseRequested(handler: (event: CloseRequest) => void | Promise<void>): Promise<() => void>;
}

/**
 * Files dragged over or dropped on the window. `x`/`y` are CSS pixels in the viewport. `paths` is
 * known on desktop from the start of a drag; an embedded webview only learns them at the drop, and
 * gets an empty list when the platform withholds them.
 */
export interface FileDropEvent {
  type: "enter" | "over" | "drop" | "leave";
  paths?: string[];
  x: number;
  y: number;
}

/** What an embedding host allows. The desktop app allows everything and leaves `capabilities` undefined. */
export interface HostCapabilities {
  /** Opening comparisons in the CompareCraft desktop app (VS Code: a trusted local window, files on disk). */
  readonly desktop: boolean;
  /** Showing files in the operating system's file manager; otherwise VS Code reveals them in its Explorer. */
  readonly revealInOS: boolean;
  /** VS Code Restricted Mode: comparisons are read-only. */
  readonly restricted: boolean;
  /** Comparison reports can be made here. */
  readonly reports: boolean;
  /** File operations in folder views that are otherwise comparison-only (`folderComparisonOnly`). */
  readonly folderOps: FolderOps;
  /** Names of the user's external tools (Open With) the host runs; the desktop app uses its own settings. */
  readonly tools: readonly string[];
  /** Open with Default Application uses this computer's applications; otherwise the embedding editor opens files. */
  readonly openInOS: boolean;
}

/** Runs an embedding host's external tool `index` (named `name`): `%1`/`%2` are `left`/`right`, `%F` is `files`. */
export interface ToolRequest {
  readonly index: number;
  readonly name: string;
  readonly left: string;
  readonly right: string;
  readonly files: readonly string[];
}

/** What folder views of an embedding host may change. */
export interface FolderOps {
  /** Copy, move, delete, rename and new folder. */
  readonly change: boolean;
  /** Deleted items can go to a recycle bin ("Use recycle bin if possible"). */
  readonly trash: boolean;
  /** Copies keep modification times, and Touch is available. */
  readonly times: boolean;
  readonly attributes: boolean;
  /** Attributes are Windows' (the read-only attribute only). */
  readonly windows: boolean;
  /** Folder Sync (Update and Mirror). */
  readonly sync: boolean;
  /** Folder Merge into an output folder. */
  readonly merge: boolean;
  /** Save Snapshot. */
  readonly snapshots: boolean;
}

/** Everything allowed: the desktop app. */
const ALL_FOLDER_OPS: FolderOps = { change: true, trash: true, times: true, attributes: true, windows: navigator.userAgent.includes("Windows"), sync: true, merge: true, snapshots: true };

export interface Host {
  readonly name: "tauri" | "vscode" | "tycho";
  /** Current capabilities (reactive where the host can change them); undefined allows everything. */
  capabilities?(): HostCapabilities;
  /** Restricts folder UI only; editable child file views retain their own capabilities. */
  readonly folderComparisonOnly?: boolean;
  listFontFamilies?(): Promise<string[]>;
  openDesktopFolder?(): Promise<void>;
  openDesktopSession?(): Promise<void>;
  invoke: typeof Core.invoke;
  listen: typeof Event.listen;
  ask: typeof Dialog.ask;
  message: typeof Dialog.message;
  open: typeof Dialog.open;
  save: typeof Dialog.save;
  readText: typeof Clipboard.readText;
  writeText: typeof Clipboard.writeText;
  openUrl: typeof Opener.openUrl;
  openPath: typeof Opener.openPath;
  revealItemInDir: typeof Opener.revealItemInDir;
  window(): HostWindow;
  /** Review just the indicated tab before closing it in an embedding host. */
  reviewTab?(tabId: string): Promise<boolean>;
  comparisonSettings?(): Promise<void>;
  compareDiskBytes?(left: string, right: string): Promise<string>;
  loadPatch?(path: string): Promise<string[]>;
  /** Reports files dragged onto the window; hosts without file drops leave this undefined. */
  onFileDrop?(handler: (event: FileDropEvent) => void): Promise<() => void>;
  /** Publishes view state to an embedding host (VS Code). Desktop leaves this undefined. */
  emit?(event: string, payload: unknown): void;
  /** Folder options the comparison engine doesn't accept (an older desktop install behind VS Code). */
  unsupportedFolderOptions?(): Promise<string[]>;
  /** Runs one of `capabilities().tools`; resolves with the command line it started. */
  runTool?(request: ToolRequest): Promise<string>;
}

let current: Host | undefined;

export function setHost(host: Host): void {
  current = host;
}

export function host(): Host {
  if (!current) throw new Error("CompareCraft host is not initialized.");
  return current;
}

export const isEmbedded = () => current?.name === "vscode";
export const isTycho = () => current?.name === "tycho";
export const canOpenDesktop = () => current?.capabilities?.().desktop ?? true;
export const revealsInOS = () => current?.capabilities?.().revealInOS ?? true;
export const reportsAvailable = () => current?.capabilities?.().reports ?? true;
export const opensInOS = () => current?.capabilities?.().openInOS ?? true;
/** The external tools of an embedding host, or undefined on the desktop (its Open With settings). */
export const hostTools = (): readonly string[] | undefined => current?.capabilities?.().tools;
export const runHostTool = (request: ToolRequest): Promise<string> => {
  const run = host().runTool;
  return run ? run(request) : Promise.reject(new Error("External tools are unavailable."));
};
export const folderComparisonOnly = () => current?.folderComparisonOnly === true;
export const folderOps = (): FolderOps => current?.capabilities?.().folderOps ?? ALL_FOLDER_OPS;
export const openDesktopFolder = (): Promise<void> => {
  const action = host().openDesktopFolder;
  if (!action) return Promise.reject(new Error("Desktop folder launch is unavailable."));
  return action();
};
export const openDesktopSession = (): Promise<void> => {
  const action = host().openDesktopSession;
  if (!action) return Promise.reject(new Error("Desktop session launch is unavailable."));
  return action();
};

export const invoke: typeof Core.invoke = (cmd, args, options) => host().invoke(cmd, args, options);
export const listen: typeof Event.listen = (event, handler, options) => host().listen(event, handler, options);
export const ask: typeof Dialog.ask = (text, options) => host().ask(text, options);
export const message: typeof Dialog.message = (text, options) => host().message(text, options);
export const open = ((options) => host().open(options)) as typeof Dialog.open;
export const save: typeof Dialog.save = (options) => host().save(options);
export const readText: typeof Clipboard.readText = () => host().readText();
export const writeText: typeof Clipboard.writeText = (text, options) => host().writeText(text, options);
export const openUrl: typeof Opener.openUrl = (url, openWith) => host().openUrl(url, openWith);
export const openPath: typeof Opener.openPath = (path, openWith) => host().openPath(path, openWith);
export const revealItemInDir: typeof Opener.revealItemInDir = (path) => host().revealItemInDir(path);
export const getCurrentWindow = (): HostWindow => host().window();
export const onFileDrop = (handler: (event: FileDropEvent) => void): Promise<() => void> =>
  current?.onFileDrop ? current.onFileDrop(handler) : Promise.resolve(() => {});
export const emit = (event: string, payload: unknown): void => current?.emit?.(event, payload);
export const unsupportedFolderOptions = (): Promise<string[]> =>
  current?.unsupportedFolderOptions ? current.unsupportedFolderOptions().catch(() => []) : Promise.resolve([]);
