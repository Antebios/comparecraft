import * as vscode from "vscode";
import {
  backupPath, CopyLease, dialogFilters, DocumentGuard, FOLDER_METHODS, isFileView, isFolderKind, isSnapshotPath, joinLines, mapPlanPaths, parseFolderActions, parseSpec, readBytes, readDataUrl,
  requireAbsolute, requireLines, requireObject, requireString, deleteEmbeddedSession, readEmbeddedSessions, supportedFolderOptions, SYNC_MODES, textFileFromBuffer,
  reportFiles, reportOmissions, titleOf, toolCommand, unsupportedCommand, unsupportedFolderOptions,
  type EmbeddedSessionRecord, type EmbeddedSpec, type ExternalTool, type FolderAction, type PlannedAction, type TextFileResult
} from "./embeddedCore";
import type { ComparisonEngine } from "./engine";
import { BackendError, errorText, UnavailableError } from "./errors";
import type { ExtensionState } from "./extensionState";
import { randomBase64, randomHex, utf8, type FileAccess } from "./fileAccess";
import {
  CancelledError, changeMode, copyItem, deleteItem, makeFolder, moveItem, renameItem, saveBackup, touchItem, type CopyProgress, type OpsContext, type OpsFs
} from "./folderActions";
import { FOLDER_SESSIONS_KEY, parseFolderSession, type FolderSession } from "./folderSessions";
import { listForMachine, upsertForMachine, type ListedSession, type SessionMachine } from "./sessionMachines";
import { listTree, pairVerdicts, placePlan, refreshTree, TREE_UNSUPPORTED_OPTIONS, type FolderTree } from "./folderTrees";
import { diskVerdict } from "./folderReceipts";
import { basename, dirname, isAbsolutePath, isUriString, pathKey, samePath, withinFolder } from "./paths";
import type { Denial, Operation } from "./policy";
import { droppedPaths, pathOf, toUri } from "./uris";
import type { CopySide } from "./virtualFolders";

export { specFromInputs } from "./embeddedCore";

export const VIEW_TYPE = "comparecraft.textCompare";
const SETTINGS_KEY = "comparecraft.embeddedSettings";
const SESSIONS_KEY = "comparecraft.embeddedSessions";
const TEXT_RULE_PROFILES_KEY = "comparecraft.textRuleProfiles";

interface LocalTextRuleProfile {
  id: string;
  name: string;
  revision: number;
  rules: Record<string, unknown>[];
}

interface LocalTextRuleLibrary {
  schemaVersion: number;
  revision: number;
  profiles: LocalTextRuleProfile[];
  shared?: boolean;
}

const EMPTY_TEXT_RULE_LIBRARY: LocalTextRuleLibrary = { schemaVersion: 1, revision: 0, profiles: [] };

/** Folder copies for folders the helper can't read directly (virtual workspaces; see virtualFolders.ts). */
export interface FolderCopies {
  side(owner: string, side: CopySide): string;
  copy(owner: string, side: CopySide, source: string, progress: CopyProgress): Promise<string>;
  /** `sources` are in `COPY_SIDES` order. */
  refresh(owner: string, sources: readonly string[], rels: readonly string[], progress: CopyProgress): Promise<void>;
  /** A local copy of one file in `slot`, named like the original. */
  file(owner: string, slot: string, source: string): Promise<string>;
  release(owner: string): Promise<void>;
}

/** The folders of a panel in the order their copies are named. */
const COPY_SIDES: readonly CopySide[] = ["left", "right", "base", "output"];

/** Where folder file operations run (see folderActions.ts). */
export interface FolderStorage {
  /** The extension host's disk; undefined in browser VS Code. */
  readonly disk?: OpsFs;
  /** VS Code's file system providers (virtual workspaces, and everything in the browser). */
  readonly provider: OpsFs;
  /** Deleted disk items can go to a trash here (sometimes not; then the host asks). */
  readonly diskTrash: boolean;
  /** The disk is Windows': Attributes has only the read-only attribute. */
  readonly windows: boolean;
}

/** Copy to Right/Left and the other folder file operations a panel may offer. */
export interface FolderOpsCapabilities {
  /** Copy, move, delete, rename and new folder. */
  readonly change: boolean;
  /** Deleted items can go to a recycle bin. */
  readonly trash: boolean;
  /** Copies keep modification times, and Touch is available. */
  readonly times: boolean;
  readonly attributes: boolean;
  /** Attributes are Windows' (read-only only). */
  readonly windows: boolean;
  /** Folder Sync (Update and Mirror). */
  readonly sync: boolean;
  /** Folder Merge into an output folder. */
  readonly merge: boolean;
  /** Save Snapshot. */
  readonly snapshots: boolean;
}

/** What the webview may offer (see `capabilities` requests); enforcement stays in this host. */
export interface WebviewCapabilities {
  readonly desktop: boolean;
  readonly revealInOS: boolean;
  readonly restricted: boolean;
  /** Comparison reports (the helper or the WebAssembly engine makes them). */
  readonly reports: boolean;
  readonly folderOps: FolderOpsCapabilities;
  /** Names of the external tools (Open With) this panel may run, in `comparecraft.externalTools` order. */
  readonly tools: readonly string[];
  /** Open with Default Application uses this computer's applications; otherwise VS Code opens the file. */
  readonly openInOS: boolean;
}

/** A report to show to the user (the report dialog's View in Browser). */
export interface ShownReport {
  readonly content: string;
  readonly html: boolean;
  readonly title: string;
}

/** The desktop `item_info` and `execute_actions` results the shared folder view expects. */
interface ItemInfo { exists: boolean; dir: boolean; size: number; modified: number | null; mode: number }
interface ActionResult { rel: string; op: string; ok: boolean; error?: string }

/** Backups of files replaced by copies and moves (VS Code settings comparecraft.backups.*). */
export interface BackupSettings {
  readonly kind: string;
  readonly folder: string;
}

export interface EmbeddedHost {
  log(message: string): void;
  /** Why an operation isn't available for these paths here (see policy.ts), or undefined. */
  denial(operation: Operation, paths?: readonly string[]): Denial | undefined;
  /** Offers to open a view the embedded panel does not provide in the desktop app; `reason` says why. */
  openInDesktop(kind: string, paths: readonly string[], reason?: string, options?: Pick<EmbeddedSpec, "titles" | "readOnly">): Promise<void>;
  /** Called after a merge result is written; offers explicit review and staging. */
  afterMergeSaved(file: string): Promise<void>;
  /** Asks in a modal dialog; resolves to the chosen button, or undefined when cancelled. */
  confirm(message: string, detail: string | undefined, buttons: readonly string[]): Promise<string | undefined>;
  /** Backups to make before files are replaced, or undefined when they are off. */
  backups(): BackupSettings | undefined;
  /** Shows a report: in a browser on this computer, or else in a VS Code tab. */
  showReport(report: ShownReport): Promise<void>;
  /** Copies of virtual folders for the helper; undefined where no helper can run (browser VS Code). */
  readonly folderCopies?: FolderCopies;
  readonly folderStorage: FolderStorage;
  /** The user's external tools (`comparecraft.externalTools`: user or remote settings, never workspace settings). */
  externalTools(): readonly ExternalTool[];
  /** Starts a program without a shell and without waiting for it; undefined where none can run (browser VS Code). */
  readonly spawnTool?: (program: string, args: readonly string[]) => Promise<void>;
  /** Opens a file of this computer in its default application; false when nothing opened it. */
  openInOS(file: string): Promise<boolean>;
  /** The machine sessions saved now belong to (see sessionMachines.ts). */
  machine(): SessionMachine;
}

/** Most file contents a report made by the WebAssembly engine reads (`report.makeData`). */
const MAX_REPORT_BYTES = 256 * 2 ** 20;

const assertAllowed = (denial: Denial | undefined): void => {
  if (denial) throw new UnavailableError(denial.reason, denial.fix);
};

/** This machine's saved session named `name` (names are unique per machine), or null. */
function findListed<T extends { name: string; saved: boolean; savedOn?: string }>(sessions: readonly T[], name: string): T | null {
  const key = name.toLowerCase();
  return sessions.find(session => !session.savedOn && session.saved && session.name.toLowerCase() === key) ?? null;
}

/** Whether VS Code wraps lines by default (`editor.wordWrap` other than "off"). */
export const editorWordWrap = () => vscode.workspace.getConfiguration("editor").get<string>("wordWrap", "off") !== "off";

function userTextRuleLibraryPath(): string {
  const inspection = vscode.workspace.getConfiguration("comparecraft").inspect<string>("textRuleLibraryPath");
  if ([inspection?.workspaceValue, inspection?.workspaceFolderValue, inspection?.workspaceLanguageValue, inspection?.workspaceFolderLanguageValue]
    .some(value => typeof value === "string" && value.trim() !== "")) {
    throw new Error("textRuleLibraryPath must be set in user or remote-user settings, not workspace settings.");
  }
  const value = inspection?.globalValue?.trim() ?? "";
  return value ? requireAbsolute(value, "text-rule profile library path") : "";
}

const FOLDER_OPTION_NAMES: Record<string, string> = { respectGitignore: ".gitignore handling", detectMoves: "moved-file detection" };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const eolOf = (document: vscode.TextDocument): "\n" | "\r\n" => document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";

function validateLocalTextRuleLibrary(value: LocalTextRuleLibrary): void {
  if (!isObject(value) || value.schemaVersion !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.profiles) || value.profiles.length > 100) {
    throw new Error("The local text-rule profile library has an invalid or unsupported format.");
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const profile of value.profiles) {
    if (!isObject(profile) || typeof profile.id !== "string" || !profile.id || profile.id.length > 128
      || typeof profile.name !== "string" || !profile.name.trim() || profile.name.length > 128
      || !Number.isSafeInteger(profile.revision) || profile.revision < 0 || !Array.isArray(profile.rules)) {
      throw new Error("The local text-rule profile library contains an invalid profile.");
    }
    if (ids.has(profile.id)) throw new Error(`The local text-rule profile library contains duplicate ID "${profile.id}".`);
    const name = profile.name.toLowerCase();
    if (names.has(name)) throw new Error(`The local text-rule profile library contains duplicate name "${profile.name}".`);
    ids.add(profile.id);
    names.add(name);
  }
}

/** The deepest folder containing all of `folders`. */
function commonFolder(folders: readonly string[]): string {
  let common = folders[0]!;
  while (!folders.every(folder => samePath(common, folder) || withinFolder(common, folder))) {
    const parent = dirname(common);
    if (samePath(parent, common)) break;
    common = parent;
  }
  return common;
}

const OPERATION_TITLES: Record<FolderAction["op"], string> = {
  copy: "Copying", move: "Moving", delete: "Deleting", rename: "Renaming", mkdir: "Creating folders", touch: "Touching", chmod: "Changing attributes"
};
const progressTitle = (actions: readonly FolderAction[]): string =>
  actions.every(action => action.op === actions[0]!.op) ? OPERATION_TITLES[actions[0]!.op] : "Changing files";

function perform(ctx: OpsContext, action: FolderAction): Promise<void> {
  switch (action.op) {
    case "copy":
      return copyItem(ctx, action.from, action.to);
    case "move":
      return moveItem(ctx, action.from, action.to);
    case "delete":
      return deleteItem(ctx, action.to);
    case "rename":
      return renameItem(ctx, action.from, action.to);
    case "mkdir":
      return makeFolder(ctx, action.to);
    case "touch":
      return touchItem(ctx, action.to, action.from !== undefined ? { from: action.from } : { time: action.time! }, action.recursive);
    case "chmod":
      return changeMode(ctx, action.to, action.mode, action.mask);
  }
}

/** Owns every embedded comparison panel, including panels restored after a window reload. */
export class EmbeddedPanels implements vscode.Disposable {
  private readonly panels = new Set<EmbeddedPanel>();
  private sessionWrites: Promise<void> = Promise.resolve();
  private readonly origins = new Map<EmbeddedPanel, { token: string; parent: EmbeddedPanel; paths: string[]; epoch: number }>();
  private disposing = false;

  constructor(readonly context: vscode.ExtensionContext, readonly globalState: ExtensionState, readonly engine: ComparisonEngine, readonly files: FileAccess, readonly host: EmbeddedHost) {
    context.subscriptions.push(vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
      deserializeWebviewPanel: async (panel, state) => {
        try {
          const spec = parseSpec(state);
          if (isFolderKind(spec.kind)) await this.validateFolder(spec);
          this.attach(panel, isFolderKind(spec.kind) ? spec : { ...spec, output: null });
          if (spec.kind === "merge" && spec.output) void this.offerMergedText(spec);
        } catch (error) {
          host.log(`Discarded an embedded comparison that could not be restored: ${errorText(error)}`);
          void vscode.window.showWarningMessage(`CompareCraft could not restore the comparison: ${errorText(error)}`);
          panel.dispose();
        }
      }
    }), vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration("editor.wordWrap")) this.broadcastSettings();
    }));
  }

  get count(): number {
    return this.panels.size;
  }

  /** Open panels; used by integration tests. */
  get all(): EmbeddedPanel[] {
    return [...this.panels];
  }

  get isDisposing(): boolean {
    return this.disposing;
  }

  /** Text sessions as lists show them: this machine's first, then other machines' labeled `savedOn`. */
  listSessions(): ListedSession<EmbeddedSessionRecord>[] {
    return listForMachine(readEmbeddedSessions(this.globalState.get<unknown>(SESSIONS_KEY)), this.host.machine());
  }

  findSession(name: string): ListedSession<EmbeddedSessionRecord> | null {
    return findListed(this.listSessions(), name);
  }

  /** Saves a text session as this machine's. */
  saveSession(value: unknown): Promise<void> {
    const write = this.sessionWrites.then(async () => {
      const current = readEmbeddedSessions(this.globalState.get<unknown>(SESSIONS_KEY));
      const next = upsertForMachine(current, requireObject(value, "session"), this.host.machine(), () => randomHex(8));
      await this.globalState.update(SESSIONS_KEY, next);
    });
    this.sessionWrites = write.catch(() => {});
    return write;
  }

  deleteSession(id: string): Promise<void> {
    const write = this.sessionWrites.then(async () => {
      const current = this.globalState.get<unknown>(SESSIONS_KEY);
      await this.globalState.update(SESSIONS_KEY, deleteEmbeddedSession(current, id));
    });
    this.sessionWrites = write.catch(() => {});
    return write;
  }

  /** Throws when this environment can't compare the spec's folders inside VS Code. */
  async validateFolder(spec: EmbeddedSpec): Promise<void> {
    const reason = await this.folderUnsupported(spec.paths);
    if (reason) throw new UnavailableError(reason);
    for (const [index, file] of spec.paths.entries()) {
      if (!file) continue;
      const type = (await this.files.stat(requireAbsolute(file)))?.type;
      const output = spec.kind === "fmerge" && index === 3;
      // A merge's output folder is created by merging into it; a snapshot file stands in for a folder it reads.
      const fits = output ? type === undefined || type === "folder" : type === "folder" || (type === "file" && isSnapshotPath(file));
      if (!fits) throw new Error(`Not a folder${output ? "" : " or folder snapshot"}: ${file}`);
    }
  }

  /** Why folders can't be compared here, or undefined. */
  async folderUnsupported(paths: readonly string[] = []): Promise<string | undefined> {
    return this.host.denial("folder", paths)?.reason;
  }

  /**
   * Which engine compares these folders: the helper, reading them on disk or from copies, or else the
   * WebAssembly engine on folders listed through VS Code (browser VS Code, no or an old helper).
   */
  async folderEngine(paths: readonly string[]): Promise<"helper" | "trees"> {
    const helper = await this.engine.helper();
    const virtual = paths.some(file => file && !this.files.isLocal(file));
    return helper?.supports(...FOLDER_METHODS) && (!virtual || this.host.folderCopies) ? "helper" : "trees";
  }

  /** Folder options for the tree methods: those the engine knows, without the ones trees can't honor. */
  async treeOptions(options: Record<string, unknown>): Promise<Record<string, unknown>> {
    const known = (await this.engine.wasm()).info.folderOptions;
    const { options: kept } = supportedFolderOptions(options, known);
    for (const key of TREE_UNSUPPORTED_OPTIONS) delete kept[key];
    return kept;
  }

  /** One listed side: a folder, or the tree a snapshot file records. */
  async listSide(path: string, progress: CopyProgress, now: number, crc = false): Promise<FolderTree> {
    if (isSnapshotPath(path) && (await this.files.stat(path))?.type === "file") {
      const tree = JSON.parse(new TextDecoder().decode(await this.files.readFile(path))) as FolderTree;
      if (tree.format !== "comparecraft-snapshot" || !Array.isArray(tree.entries)) throw new Error(`${path} isn't a CompareCraft snapshot.`);
      return tree;
    }
    return listTree(this.files, path, progress, now, { crc });
  }

  async supportsFolder(): Promise<boolean> {
    return !(await this.folderUnsupported());
  }

  /** What the webview of a panel showing `spec` may offer. */
  capabilities(spec: Pick<EmbeddedSpec, "kind" | "paths">): WebviewCapabilities {
    const paths = spec.paths;
    return {
      desktop: !this.host.denial("desktop", paths),
      revealInOS: !this.host.denial("revealInOS", paths),
      restricted: Boolean(this.host.denial("save")),
      reports: !this.host.denial("reports", paths),
      folderOps: this.folderOps(spec),
      tools: this.host.spawnTool && !this.host.denial("tools", paths) ? this.host.externalTools().map(tool => tool.name) : [],
      openInOS: !this.host.denial("openInOS", paths),
    };
  }

  private folderOps(spec: Pick<EmbeddedSpec, "kind" | "paths">): FolderOpsCapabilities {
    const storage = this.host.folderStorage;
    const folders = spec.paths.filter(Boolean);
    const change = isFolderKind(spec.kind) && !this.host.denial("files", folders);
    // Times, permissions and trashes are the disk's; providers have none of them.
    const disk = change && Boolean(storage.disk) && folders.every(file => !isUriString(file));
    return { change, trash: disk && storage.diskTrash, times: disk, attributes: disk, windows: disk && storage.windows, sync: change, merge: change, snapshots: change };
  }

  /**
   * A snapshot of `folder` (the desktop's Save Snapshot) as the text of a `.ccsnap` file. Virtual folders are
   * read from a copy of their own.
   */
  async snapshot(folder: string, crc: boolean, emptyDirs: boolean, options: Record<string, unknown> | null): Promise<{ text: string; count: number }> {
    const reason = await this.folderUnsupported([folder]);
    if (reason) throw new UnavailableError(reason);
    if (await this.folderEngine([folder]) === "trees") {
      const now = Date.now();
      const tree = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: "CompareCraft: reading the folder for its snapshot", cancellable: true
      }, (progress, token) => listTree(this.files, folder, {
        report: (count, bytes) => progress.report({ message: `${count} files (${Math.round(bytes / 1024)} KB)` }),
        cancelled: () => token.isCancellationRequested
      }, now, { crc }));
      const made = (await this.engine.wasm()).call<{ snapshot: Record<string, unknown>; count: number }>("folder.snapshotTree", {
        tree, crc, emptyDirs, options: options && (await this.treeOptions(options)), now
      });
      return { text: `${JSON.stringify({ ...made.snapshot, root: folder }, null, 2)}\n`, count: made.count };
    }
    const helper = (await this.engine.helper())!;
    if (!helper.supports("folder.snapshot")) throw new UnavailableError(`Update CompareCraft: the installed backend ${helper.info.server.version} can't save folder snapshots.`);
    const copies = this.host.folderCopies;
    const owner = randomHex(8);
    try {
      const local = this.files.isLocal(folder) ? folder : await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: "CompareCraft: reading the folder for its snapshot", cancellable: true
      }, (progress, token) => copies!.copy(owner, "left", folder, {
        report: (count, bytes) => progress.report({ message: `${count} files (${Math.round(bytes / 1024)} KB)` }),
        cancelled: () => token.isCancellationRequested
      }));
      const made = await this.engine.request<{ snapshot: Record<string, unknown>; count: number }>("folder.snapshot", {
        folder: local, crc, emptyDirs, options: options && (await this.folderOptions(options))
      });
      // The snapshot records the folder it was taken of, not the copy.
      return { text: `${JSON.stringify({ ...made.snapshot, root: folder }, null, 2)}\n`, count: made.count };
    } finally {
      if (!this.files.isLocal(folder)) await copies?.release(owner).catch(error => this.host.log(`Could not remove folder copies: ${errorText(error)}`));
    }
  }

  /** Tells every panel that trust or other capabilities changed. */
  broadcastCapabilities(): void {
    for (const panel of this.panels) panel.notify("host-capabilities", this.capabilities(panel.state.spec));
  }

  private warnedFolderOptions = false;

  /**
   * Leaves out folder options the helper doesn't accept: an older desktop install rejects unknown
   * fields, which would fail every folder comparison. Warns once when an enabled option is dropped.
   */
  async folderOptions(options: Record<string, unknown>): Promise<Record<string, unknown>> {
    const backend = await this.engine.helper();
    if (!backend) throw new UnavailableError((await this.folderUnsupported()) ?? "Folder comparison needs the CompareCraft helper.");
    const { options: kept, dropped } = supportedFolderOptions(options, backend.info.capabilities.folderOptions);
    const enabled = dropped.filter(key => options[key] === true);
    if (enabled.length && !this.warnedFolderOptions) {
      this.warnedFolderOptions = true;
      const names = enabled.map(key => FOLDER_OPTION_NAMES[key] ?? key).join(" and ");
      this.host.log(`The CompareCraft backend ${backend.info.server.version} does not accept folder options: ${dropped.join(", ")}.`);
      void vscode.window.showWarningMessage(
        `The installed CompareCraft desktop app (${backend.info.server.version}) is older than this extension, so ${names} ${enabled.length > 1 ? "are" : "is"} off in folder comparisons. Update CompareCraft to use ${enabled.length > 1 ? "them" : "it"}.`
      );
    }
    return kept;
  }

  /** Folder Session Settings options that can't be used for these folders; the webview shows them disabled. */
  async unsupportedFolderOptions(paths: readonly string[] = []): Promise<string[]> {
    if (await this.folderEngine(paths) === "trees") return [...TREE_UNSUPPORTED_OPTIONS];
    const backend = await this.engine.helper();
    return backend ? unsupportedFolderOptions(backend.info.capabilities.folderOptions) : [];
  }

  folderSessions(): FolderSession[] {
    const value = this.globalState.get<unknown>(FOLDER_SESSIONS_KEY) ?? [];
    if (!Array.isArray(value)) throw new Error("Invalid stored folder session library.");
    return value.map(parseFolderSession).sort((a, b) => b.modified - a.modified);
  }

  /** Folder sessions as lists show them: this machine's first, then other machines' labeled `savedOn`. */
  listedFolderSessions(): ListedSession<FolderSession>[] {
    return listForMachine(this.folderSessions(), this.host.machine());
  }

  private storageWrite: Promise<void> = Promise.resolve();
  updateSessions(update: (sessions: FolderSession[]) => FolderSession[]): Promise<void> {
    const write = this.storageWrite.then(() =>
      this.globalState.update(FOLDER_SESSIONS_KEY, update(this.folderSessions())));
    this.storageWrite = write.catch(error => this.host.log(`Folder session persistence failed: ${errorText(error)}`));
    return write;
  }

  broadcastSettings(): void {
    for (const panel of this.panels) panel.notify("settings-changed", null);
  }

  /** Files whose current text isn't on disk: dirty VS Code documents and unsaved sides of embedded comparisons. */
  unsavedPaths(): string[] {
    const paths = vscode.workspace.textDocuments
      .filter(document => document.isDirty && document.uri.scheme !== "untitled")
      .map(document => pathOf(document.uri));
    for (const panel of this.panels) {
      const { spec, dirty } = panel.state;
      dirty.forEach((changed, side) => { if (changed && spec.paths[side]) paths.push(spec.paths[side]!); });
      if (spec.kind === "merge" && spec.output && spec.paths[3]) paths.push(spec.paths[3]);
    }
    return paths;
  }

  bindOrigin(parent: EmbeddedPanel, child: EmbeddedPanel): string {
    const bases = parent.state.spec.paths, paths = child.state.spec.paths;
    if (!isFolderKind(parent.state.spec.kind) || paths.length !== 2 ||
      !paths.every((file, side) => withinFolder(bases[side] ?? "", file))) {
      throw new Error("The file comparison does not belong to this folder panel.");
    }
    if (this.origins.size >= 256) throw new Error("Too many originating file comparisons. Close some child panels first.");
    const token = randomHex(24);
    this.origins.set(child, { token, parent, paths: [...paths], epoch: parent.folderEpoch });
    return token;
  }

  releaseOrigins(panel: EmbeddedPanel): void {
    for (const [child, origin] of this.origins) {
      if (child === panel || origin.parent === panel) {
        origin.parent.notify("folder-origin-disposed", { token: origin.token });
        this.origins.delete(child);
      }
    }
  }

  async completeOrigin(child: EmbeddedPanel): Promise<void> {
    const origin = this.origins.get(child);
    if (!origin || origin.epoch !== origin.parent.folderEpoch || !this.panels.has(origin.parent)) return;
    const spec = child.state.spec;
    if (!origin.paths.every((file, side) => pathKey(file) === pathKey(spec.paths[side] ?? ""))) return;
    const sequence = child.completionSequence;
    try {
      const verdict = await diskVerdict(spec, <T>(method: string, params: Record<string, unknown>) => this.engine.request<T>(method, params));
      if (this.origins.get(child) !== origin || origin.epoch !== origin.parent.folderEpoch || child.completionSequence !== sequence) return;
      origin.parent.notify("folder-comparison", { token: origin.token, receipt: {
        paths: [...origin.paths], result: { status: verdict === "same" || verdict === "sameBinary" ? "same" :
          verdict === "similar" ? "similar" : "diff", content: verdict }
      } });
    } catch (error) {
      this.host.log(`Saved-disk comparison failed: ${errorText(error)}`);
      if (this.origins.get(child) === origin && origin.epoch === origin.parent.folderEpoch && child.completionSequence === sequence) {
        origin.parent.notify("folder-comparison", { token: origin.token, receipt: { paths: [...origin.paths], result: { status: "error", error: errorText(error) } } });
      }
    }
  }

  open(spec: EmbeddedSpec): EmbeddedPanel {
    // Kept alive while hidden: a reload would lose merge choices and undo history, and would re-read
    // files as their new baseline, hiding edits made in other tabs from the stale-write check.
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, titleOf(spec), vscode.ViewColumn.Active, { enableFindWidget: false, retainContextWhenHidden: true });
    return this.attach(panel, spec);
  }

  private attach(panel: vscode.WebviewPanel, spec: EmbeddedSpec): EmbeddedPanel {
    const embedded = new EmbeddedPanel(this, panel, spec);
    this.panels.add(embedded);
    panel.onDidDispose(() => this.panels.delete(embedded));
    return embedded;
  }

  /** Offers unsaved merged text from a merge that was closed or reloaded; resolution choices are not kept. */
  async offerMergedText(spec: EmbeddedSpec): Promise<void> {
    if (!spec.output) return;
    const choice = await vscode.window.showWarningMessage(
      `CompareCraft: "${titleOf(spec)}" had unsaved merge changes that cannot be restored as choices.`, "Open Merged Text as Untitled"
    );
    if (choice === "Open Merged Text as Untitled") {
      const document = await vscode.workspace.openTextDocument({ content: spec.output.join("\n") });
      await vscode.window.showTextDocument(document, { preview: false });
    }
  }

  /** Offers to recover unsaved side text from a comparison that was closed. */
  async offerRestore(spec: EmbeddedSpec): Promise<void> {
    const restore = spec.restore;
    if (!restore || (!restore[0] && !restore[1])) return;
    const choice = await vscode.window.showWarningMessage(
      `CompareCraft: "${titleOf(spec)}" was closed with unsaved changes.`, "Restore Comparison", "Open as Untitled"
    );
    if (choice === "Restore Comparison") {
      this.open(spec);
    } else if (choice === "Open as Untitled") {
      for (const lines of restore) {
        if (!lines) continue;
        const document = await vscode.workspace.openTextDocument({ content: lines.join("\n") });
        await vscode.window.showTextDocument(document, { preview: false });
      }
    }
  }

  dispose(): void {
    this.disposing = true;
    for (const panel of [...this.panels]) panel.panel.dispose();
  }
}

/** One webview comparison. VS Code documents are the source of truth for every editable side. */
export class EmbeddedPanel {
  folderEpoch = 0;
  completionSequence = 0;
  private completionTimer: ReturnType<typeof setTimeout> | undefined;
  private isDisposed = false;
  readonly guard = new DocumentGuard();
  /** Requests received from the webview (invoke commands by name), oldest first; for diagnostics and tests. */
  readonly received: string[] = [];
  private spec: EmbeddedSpec;
  private dirty: [boolean, boolean] = [false, false];
  private readonly saving = new Set<string>();
  private readonly watchers = new Map<string, vscode.Disposable>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly deferred: (() => void)[] = [];
  /** Identifies this panel's copies of virtual folders. */
  private readonly copyOwner = randomHex(8);
  /** Jobs that use those copies; closing the panel removes the copies once no job uses them. */
  private readonly copyLease = new CopyLease(async () => { await this.owner.host.folderCopies?.release(this.copyOwner); });
  /** The folders of the latest folder comparison; file operations stay inside them. */
  private folderRoots: string[] | undefined;
  /** Folders outside the compared ones that file operations may write to: chosen in VS Code's dialogs or confirmed. */
  private readonly approved: string[] = [];
  /** Files chosen in this panel's Save dialogs (reports are written only there). */
  private readonly saveTargets = new Set<string>();

  constructor(private readonly owner: EmbeddedPanels, readonly panel: vscode.WebviewPanel, spec: EmbeddedSpec) {
    this.spec = spec;
    if (spec.restore) this.dirty = [!!spec.restore[0], !!spec.restore[1]];
    const media = vscode.Uri.joinPath(owner.context.extensionUri, "media", "webview");
    panel.webview.options = { enableScripts: true, localResourceRoots: [media] };
    this.disposables.push(
      panel.webview.onDidReceiveMessage(message => void this.onMessage(message)),
      vscode.workspace.onDidChangeTextDocument(event => this.documentChanged(event.document)),
      vscode.workspace.onDidSaveTextDocument(document => {
        if (this.spec.paths.some(file => file && pathKey(file) === pathKey(pathOf(document.uri)))) this.scheduleCompletion();
      }),
      panel.onDidDispose(() => this.disposed())
    );
    this.updateTitle();
    void this.render(media);
  }

  /** Current spec including unsaved side text, as last reported by the webview. */
  get state(): { spec: EmbeddedSpec; dirty: [boolean, boolean] } {
    return { spec: this.spec, dirty: [...this.dirty] };
  }

  private async render(media: vscode.Uri): Promise<void> {
    const webview = this.panel.webview;
    try {
      // Browser VS Code serves extension files over HTTP, where the file system API can't check them.
      if (media.scheme === "file") await vscode.workspace.fs.stat(vscode.Uri.joinPath(media, "webview.js"));
    } catch (error) {
      if (this.isDisposed) return;
      const reason = error instanceof vscode.FileSystemError
        ? "The embedded UI bundle is missing. Run npm run build:webview in the repository root, then reopen the comparison."
        : errorText(error);
      webview.html = `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';"></head><body style="padding:1em">${escapeHtml(`CompareCraft: ${reason}`)}</body></html>`;
      return;
    }
    // The panel may have been closed while the bundle was checked.
    if (this.isDisposed) return;
    const nonce = randomBase64(16);
    const script = webview.asWebviewUri(vscode.Uri.joinPath(media, "webview.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(media, "webview.css"));
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data:`,
      `font-src ${webview.cspSource}`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`
    ].join("; ");
    webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
<title>CompareCraft</title>
</head>
<body>
<div id="root"></div>
<script type="module" nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }

  private updateTitle(): void {
    this.panel.title = `${this.dirty[0] || this.dirty[1] ? "● " : ""}${titleOf(this.spec)}`;
  }

  private post(message: unknown): void {
    if (this.isDisposed) return;
    void this.panel.webview.postMessage(message);
  }

  private postEvent(event: string, payload: unknown): void {
    this.post({ type: "event", event, payload });
  }

  notify(event: string, payload: unknown): void {
    this.postEvent(event, payload);
  }

  private async onMessage(message: unknown): Promise<void> {
    if (!isObject(message)) return;
    if (message.type === "state") {
      try {
        const state = requireObject(message.state, "state");
        this.spec = parseSpec(state);
        if (!isFolderKind(this.spec.kind)) this.scheduleCompletion();
        const dirty = state.dirty;
        this.dirty = Array.isArray(dirty) ? [dirty[0] === true, dirty[1] === true] : [false, false];
        this.updateTitle();
      } catch (error) {
        this.owner.host.log(`Ignored invalid embedded state: ${errorText(error)}`);
      }
      return;
    }
    if (message.type !== "request" || typeof message.id !== "number" || typeof message.method !== "string") return;
    const params = message.params;
    if (this.received.length < 1000) this.received.push(message.method === "invoke" && isObject(params) && typeof params.cmd === "string" ? params.cmd : message.method);
    try {
      const result = await this.handle(message.method, params);
      this.post({ type: "response", id: message.id, ok: true, result: result ?? null });
    } catch (error) {
      if (!(error instanceof BackendError) && !(error instanceof Error && error.name === "ConflictError")) {
        this.owner.host.log(`Embedded ${message.method} failed: ${errorText(error)}`);
      }
      this.post({ type: "response", id: message.id, ok: false, error: errorText(error) });
    }
    for (const run of this.deferred.splice(0)) run();
  }

  /** Handles one validated webview request. Public so integration tests can drive real documents. */
  async handle(method: string, params: unknown): Promise<unknown> {
    const p = isObject(params) ? params : {};
    switch (method) {
      case "init":
        return this.spec;
      case "capabilities":
        return this.owner.capabilities(this.spec);
      case "invoke":
        return this.invoke(requireString(p.cmd, "command"), isObject(p.args) ? p.args : {});
      case "ask": {
        const ok = typeof p.okLabel === "string" ? p.okLabel : "Yes";
        const text = requireString(p.message, "message");
        const show = p.kind === "error" ? vscode.window.showErrorMessage : vscode.window.showWarningMessage;
        return await show(text, { modal: true, detail: typeof p.title === "string" ? p.title : undefined }, ok) === ok;
      }
      case "message": {
        const text = requireString(p.message, "message");
        const show = p.kind === "error" ? vscode.window.showErrorMessage : p.kind === "warning" ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
        void show(`CompareCraft: ${text}`);
        return "Ok";
      }
      case "open": {
        const picked = await vscode.window.showOpenDialog({
          title: typeof p.title === "string" ? p.title : undefined,
          canSelectMany: p.multiple === true,
          canSelectFiles: p.directory !== true,
          canSelectFolders: p.directory === true,
          filters: dialogFilters(p.filters),
          defaultUri: typeof p.defaultPath === "string" && isAbsolutePath(p.defaultPath) ? toUri(p.defaultPath) : undefined
        });
        if (!picked?.length) return null;
        // A folder chosen here may receive copies and moves (Copy to Folder) without another question.
        if (p.directory === true) this.approved.push(...picked.map(pathOf));
        return p.multiple === true ? picked.map(pathOf) : pathOf(picked[0]!);
      }
      case "save": {
        const picked = await vscode.window.showSaveDialog({
          title: typeof p.title === "string" ? p.title : undefined,
          filters: dialogFilters(p.filters),
          defaultUri: typeof p.defaultPath === "string" && isAbsolutePath(p.defaultPath) ? toUri(p.defaultPath) : undefined
        });
        if (!picked) return null;
        this.saveTargets.add(pathKey(pathOf(picked)));
        return pathOf(picked);
      }
      case "clipboard.read":
        return vscode.env.clipboard.readText();
      case "clipboard.write":
        return vscode.env.clipboard.writeText(requireString(p.text, "text"));
      case "openUrl": {
        const url = requireString(p.url, "URL");
        if (!/^(https?|mailto):/i.test(url)) throw new Error(`Refusing to open ${url}`);
        return vscode.env.openExternal(vscode.Uri.parse(url));
      }
      case "openPath": {
        const file = requireAbsolute(p.path);
        // Like the desktop app in a trusted local window: the default application. Elsewhere VS Code opens it.
        if (!this.owner.host.denial("openInOS", [file])) {
          if (!this.shows(file)) throw this.notShown(file);
          if (await this.owner.host.openInOS(file)) return null;
        }
        return vscode.commands.executeCommand("vscode.open", toUri(file));
      }
      case "runTool":
        return this.runTool(p);
      case "reveal": {
        // Files of a remote host, a virtual workspace or browser VS Code are shown in VS Code's Explorer.
        const file = requireAbsolute(p.path);
        return vscode.commands.executeCommand(this.owner.host.denial("revealInOS", [file]) ? "revealInExplorer" : "revealFileInOS", toUri(file));
      }
      case "close":
        this.panel.dispose();
        return null;
      case "dropPaths":
        return droppedPaths(p.uris);
      case "folderSupport":
        return { unsupported: await this.owner.unsupportedFolderOptions(this.spec.paths) };
      case "desktopFolder":
        if (!isFolderKind(this.spec.kind)) throw new Error("This action requires a folder panel.");
        await this.owner.host.openInDesktop(this.spec.kind, this.spec.paths);
        return null;
      case "desktopSession":
        assertAllowed(this.owner.host.denial("desktop", this.spec.paths));
        if (this.dirty.some(Boolean) || this.spec.restore?.some(side => side !== null)) {
          throw new Error("Save the changes in this comparison before opening it in the desktop app.");
        }
        if (!this.spec.paths.length || this.spec.paths.some(file => !file)) {
          throw new Error("Save each comparison side to a file before opening it in the desktop app. Clipboard and revision-only sides cannot be opened directly.");
        }
        await this.owner.host.openInDesktop(this.spec.kind ?? "text", this.spec.paths,
          "Open this comparison's saved files in the installed CompareCraft desktop app? View settings and merge choices stay in VS Code.", this.spec);
        return null;
      case "openTab": {
        const kind = requireString(p.kind, "view kind");
        if (isFolderKind(kind)) {
          const spec = parseSpec(p);
          await this.owner.validateFolder(spec);
          this.owner.open(spec);
          return null;
        }
        if (kind === "text") {
          return this.openChild(parseSpec({ paths: p.paths, titles: p.titles, readOnly: p.readOnly, options: p.options }), p.origin);
        }
        // Folder Merge's Merge Files: three versions and the output file.
        if (kind === "merge") return this.openChild(parseSpec({ kind, paths: p.paths, titles: p.titles, options: p.options }), undefined);
        const paths = Array.isArray(p.paths) ? p.paths.filter((item): item is string => typeof item === "string" && isAbsolutePath(item)) : [];
        if (kind === "edit") {
          // Single-file editing is VS Code's own editor; the desktop Text Edit view is not embedded.
          for (const file of paths.slice(0, 1)) await vscode.commands.executeCommand("vscode.open", toUri(file));
          return null;
        }
        // Every read-only view is available: the helper or the WebAssembly engine compares the files.
        if (isFileView(kind)) return this.openChild(parseSpec({ kind, paths: p.paths, titles: p.titles, options: p.options }), p.origin);
        await this.owner.host.openInDesktop(kind, paths);
        return null;
      }
      default:
        throw new Error(`Unknown embedded request: ${method}`);
    }
  }

  private backendRequest<T>(method: string, params: Record<string, unknown>): Promise<T> {
    return this.owner.engine.request<T>(method, params);
  }

  private async textRuleProfiles(method: "load" | "save" | "delete", args: Record<string, unknown>): Promise<LocalTextRuleLibrary> {
    const profileMethod = `textRuleProfiles.${method}`;
    const path = userTextRuleLibraryPath();
    const helper = await this.owner.engine.helper();
    if (helper) {
      if (helper.info.capabilities.textProfilesVersion !== 1 || !helper.supports(profileMethod)) {
        throw new UnavailableError(`Update CompareCraft: the installed backend ${helper.info.server.version} does not support shared text-rule profiles.`);
      }
      if (method !== "load" && !vscode.workspace.isTrusted) {
        throw new UnavailableError("Editing shared text-rule profiles requires a trusted VS Code workspace.");
      }
      const library = await helper.request<LocalTextRuleLibrary>(profileMethod, { ...args, path: path || null });
      return { ...library, shared: true };
    }
    if (path) {
      throw new UnavailableError("The configured shared text-rule library needs a native CompareCraft helper on this VS Code host.");
    }

    const current = this.owner.globalState.get<LocalTextRuleLibrary>(TEXT_RULE_PROFILES_KEY, EMPTY_TEXT_RULE_LIBRARY);
    validateLocalTextRuleLibrary(current);
    if (method === "load") return { ...JSON.parse(JSON.stringify(current)) as LocalTextRuleLibrary, shared: false };
    if (!vscode.workspace.isTrusted) throw new UnavailableError("Editing text-rule profiles requires a trusted VS Code workspace.");

    const expectedRevision = requireCount(args.expectedRevision, "profile library revision");
    if (expectedRevision !== current.revision) {
      throw new Error(`The profile library changed from revision ${expectedRevision} to ${current.revision}. Reload it before saving.`);
    }
    const next = JSON.parse(JSON.stringify(current)) as LocalTextRuleLibrary;
    if (method === "save") {
      const input = requireObject(args.profile, "text-rule profile");
      const profile: LocalTextRuleProfile = {
        id: requireString(input.id, "profile ID"),
        name: requireString(input.name, "profile name").trim(),
        revision: requireCount(input.revision, "profile revision"),
        rules: Array.isArray(input.rules) ? input.rules.map((rule) => requireObject(rule, "text rule")) : []
      };
      if (!profile.name || profile.name.length > 128) throw new Error("Profile names must contain 1 to 128 characters.");
      if (!profile.id || profile.id.length > 128) throw new Error("Profile IDs must contain 1 to 128 characters.");
      if (next.profiles.some(other => other.id !== profile.id && other.name.toLowerCase() === profile.name.toLowerCase())) {
        throw new Error(`A profile named "${profile.name}" already exists.`);
      }
      const wasm = await this.owner.engine.wasm();
      wasm.call("text.validateRules", { rules: { textRules: profile.rules } });
      const index = next.profiles.findIndex(other => other.id === profile.id);
      if (index >= 0) {
        if (profile.revision !== next.profiles[index]!.revision) throw new Error("This profile changed. Reload the library before saving.");
        profile.revision = next.profiles[index]!.revision + 1;
        next.profiles[index] = profile;
      } else {
        if (profile.revision !== 0) throw new Error("This profile no longer exists. Reload the library before saving.");
        if (next.profiles.length >= 100) throw new Error("The profile library is limited to 100 profiles.");
        profile.revision = 1;
        next.profiles.push(profile);
      }
    } else {
      const id = requireString(args.id, "profile ID");
      const length = next.profiles.length;
      next.profiles = next.profiles.filter(profile => profile.id !== id);
      if (next.profiles.length === length) throw new Error("This profile no longer exists. Reload the library before deleting it.");
    }
    next.revision++;
    validateLocalTextRuleLibrary(next);
    await this.owner.globalState.update(TEXT_RULE_PROFILES_KEY, next);
    return { ...next, shared: false };
  }

  private openChild(spec: EmbeddedSpec, origin: unknown): { originToken: string } | null {
    if (origin !== undefined && origin !== true) throw new Error("Invalid file comparison origin.");
    if (origin === true && (!isFolderKind(this.spec.kind) || !spec.paths.every((file, side) => withinFolder(this.spec.paths[side] ?? "", file)))) {
      throw new Error("The file comparison does not belong to this folder panel.");
    }
    const child = this.owner.open(spec);
    try {
      if (origin !== true) return null;
      const originToken = this.owner.bindOrigin(this, child);
      child.scheduleCompletion();
      return { originToken };
    } catch (error) {
      child.panel.dispose();
      throw error;
    }
  }

  private scheduleCompletion(): void {
    this.completionSequence++;
    clearTimeout(this.completionTimer);
    this.completionTimer = setTimeout(() => void this.owner.completeOrigin(this), 300);
  }

  private async invoke(command: string, args: Record<string, unknown>): Promise<unknown> {
    const state = this.owner.globalState;
    switch (command) {
      case "load_text":
        {
          const result = await this.loadText(requireAbsolute(args.path));
          this.scheduleCompletion();
          return result;
        }
      case "save_text": {
        if (isFolderKind(this.spec.kind)) throw unsupportedCommand(command);
        const file = requireAbsolute(args.path);
        const merge = this.spec.kind === "merge";
        if (merge && pathKey(file) !== pathKey(this.spec.paths[3] ?? "")) throw new Error("A merge can only write its result file.");
        const info = await this.saveText(args);
        this.scheduleCompletion();
        if (merge) void this.owner.host.afterMergeSaved(file).catch(error => this.owner.host.log(`Merge follow-up failed: ${errorText(error)}`));
        return info;
      }
      case "diff_texts":
        return this.backendRequest("text.diff", {
          left: requireLines(args.left, "left text"), right: requireLines(args.right, "right text"), rules: requireObject(args.rules, "rules")
        });
      case "validate_text_rules":
        return this.backendRequest("text.validateRules", { rules: requireObject(args.rules, "rules") });
      case "load_text_rule_profiles":
        return this.textRuleProfiles("load", args);
      case "save_text_rule_profile":
        return this.textRuleProfiles("save", args);
      case "delete_text_rule_profile":
        return this.textRuleProfiles("delete", args);
      case "merge_texts":
        return this.backendRequest("text.merge", {
          base: requireLines(args.base, "base text"), left: requireLines(args.left, "left text"),
          right: requireLines(args.right, "right text"), rules: requireObject(args.rules, "rules")
        });
      case "path_info":
        return this.backendRequest("path.info", { path: requireAbsolute(args.path) });
      case "compare_folders": {
        this.folderEpoch++;
        this.owner.releaseOrigins(this);
        const left = requireAbsolute(args.left, "left folder"), right = requireAbsolute(args.right, "right folder");
        this.folderRoots = [left, right];
        if (await this.owner.folderEngine([left, right]) === "trees") return this.compareTrees(left, right, requireObject(args.options, "folder options"));
        const options = await this.owner.folderOptions(requireObject(args.options, "folder options"));
        return this.withLocalFolders([left, right], "copy", async local =>
          mapFolderErrors(await this.backendRequest("folder.compare", { left: local[0], right: local[1], options }), local, [left, right]));
      }
      case "plan_sync": {
        // Folder Sync: the helper plans on the folders as they are now; execute_actions then performs the plan.
        if (!isFolderKind(this.spec.kind)) throw unsupportedCommand(command);
        const left = requireAbsolute(args.left, "left folder"), right = requireAbsolute(args.right, "right folder");
        const mode = requireString(args.mode, "sync mode");
        if (!(SYNC_MODES as readonly string[]).includes(mode)) throw new Error(`Invalid sync mode: ${mode}`);
        if (await this.owner.folderEngine([left, right]) === "trees") {
          this.folderRoots = [left, right];
          const result = await this.compareTrees(left, right, { ...requireObject(args.options, "folder options"), flatten: false });
          const plan = placePlan((await this.owner.engine.wasm()).call<PlannedAction[]>("folder.planSyncTree", { root: result.root, mode }), left, right);
          // A snapshot side isn't changed, as in the helper's plans.
          const snapshots = [left, right].filter(isSnapshotPath);
          return plan.filter(action => ![action.to, action.from ?? ""].some(file => snapshots.some(snap => samePath(snap, file) || withinFolder(snap, file))));
        }
        const helper = await this.owner.engine.helper();
        if (helper && !helper.supports("folder.planSync")) {
          throw new UnavailableError(`Update CompareCraft: the installed backend ${helper.info.server.version} can't plan folder syncs.`);
        }
        const options = await this.owner.folderOptions(requireObject(args.options, "folder options"));
        this.folderRoots = [left, right];
        return this.withLocalFolders([left, right], "copy", async local =>
          mapPlanPaths(await this.backendRequest<PlannedAction[]>("folder.planSync", { left: local[0], right: local[1], mode, options }), local, [left, right]));
      }
      case "make_report":
        return this.makeReport(args);
      case "save_snapshot": {
        if (!isFolderKind(this.spec.kind)) throw unsupportedCommand(command);
        const folder = requireAbsolute(args.dir, "folder"), out = requireAbsolute(args.out, "snapshot file");
        assertAllowed(this.owner.host.denial("files", [out]));
        if (!this.saveTargets.has(pathKey(out))) throw new Error("Choose where to save the snapshot in the Save dialog.");
        const options = args.options === null || args.options === undefined ? null : requireObject(args.options, "folder options");
        const { text, count } = await this.owner.snapshot(folder, args.crc === true, args.emptyDirs !== false, options);
        await vscode.workspace.fs.writeFile(toUri(out), utf8(text));
        return count;
      }
      case "compare_folder_merge": {
        if (this.spec.kind !== "fmerge") throw unsupportedCommand(command);
        const left = requireAbsolute(args.left, "left folder"), right = requireAbsolute(args.right, "right folder");
        const optional = (value: unknown, name: string) => value === undefined || value === null || value === "" ? "" : requireAbsolute(value, name);
        const base = optional(args.base, "base folder"), output = optional(args.output, "output folder");
        if (await this.owner.folderEngine([left, right, base, output]) === "trees") {
          this.folderRoots = [left, right, base, output].filter(Boolean);
          return this.mergeTrees(left, right, base, output, requireObject(args.options, "folder options"));
        }
        const helper = await this.owner.engine.helper();
        if (helper && !helper.supports("folder.merge")) {
          throw new UnavailableError(`Update CompareCraft: the installed backend ${helper.info.server.version} can't merge folders.`);
        }
        const options = await this.owner.folderOptions(requireObject(args.options, "folder options"));
        this.folderRoots = [left, right, base, output].filter(Boolean);
        // An output that is also an input is read from that input; a missing one has no files yet.
        const input = output ? [left, right].findIndex(folder => samePath(folder, output)) : -1;
        const existing = input < 0 && Boolean(output) && (await this.owner.files.stat(output))?.type === "folder";
        const folders = [left, right, base, existing ? output : ""];
        return this.withLocalFolders(folders, "copy", async local => mapFolderErrors(await this.backendRequest("folder.merge", {
          left: local[0], right: local[1], base: local[2], output: input >= 0 ? local[input] : local[3], options
        }), local, folders));
      }
      case "compare_items": {
        const left = requireAbsolute(args.left, "left folder"), right = requireAbsolute(args.right, "right folder");
        const rels = requireLines(args.rels, "relative items");
        if (await this.owner.folderEngine([left, right]) === "trees") return this.compareTreeItems(left, right, rels, requireObject(args.options, "folder options"));
        const options = await this.owner.folderOptions(requireObject(args.options, "folder options"));
        return this.withLocalFolders([left, right], rels, async local =>
          mapFolderErrors(await this.backendRequest("folder.compareItems", { left: local[0], right: local[1], rels, options }), local, [left, right]));
      }
      case "quick_compare": {
        const mode = requireString(args.mode, "comparison mode");
        if (!["size", "crc", "binary", "rules"].includes(mode)) throw new Error("Invalid comparison mode.");
        return this.backendRequest("file.quickCompare", { left: requireAbsolute(args.left), right: requireAbsolute(args.right), mode });
      }
      case "item_info": {
        const paths = requireLines(args.paths, "paths").map(file => requireAbsolute(file));
        const info: ItemInfo[] = [];
        for (let start = 0; start < paths.length; start += 64) {
          info.push(...await Promise.all(paths.slice(start, start + 64).map(file => this.itemInfo(file))));
        }
        return info;
      }
      case "execute_actions":
        return this.runActions(this.comparedFolders(command), args);
      case "read_bytes":
        return readBytes(this.owner.files, requireAbsolute(args.path), requireCount(args.offset, "offset"), requireCount(args.len, "length"));
      case "read_data_url":
        return readDataUrl(this.owner.files, requireAbsolute(args.path));
      case "hex_align": {
        const align = args.align ?? "complete";
        if (align !== "none" && align !== "fast" && align !== "complete") throw new Error("Invalid hex alignment.");
        return this.backendRequest("hex.align", { left: requireAbsolute(args.left, "left path"), right: requireAbsolute(args.right, "right path"), align });
      }
      case "compare_tables":
        return this.backendRequest("table.compare", {
          left: requireAbsolute(args.left, "left path"), right: requireAbsolute(args.right, "right path"), options: requireObject(args.options ?? {}, "table options")
        });
      case "pix_compare": {
        const params: Record<string, unknown> = {
          left: requireAbsolute(args.left, "left path"), right: requireAbsolute(args.right, "right path"),
          options: requireObject(args.options ?? {}, "picture options")
        };
        const leftData = optionalString(args.leftData, "left picture"), rightData = optionalString(args.rightData, "right picture");
        if (leftData !== null) params.leftData = leftData;
        if (rightData !== null) params.rightData = rightData;
        return this.backendRequest("pix.compare", params);
      }
      case "pix_image":
        return this.backendRequest("pix.image", { path: requireAbsolute(args.path) });
      case "load_settings":
        // The embedded UI has no Options dialog: wrapping follows VS Code (per-tab View > Word Wrap still applies).
        return { ...state.get<Record<string, unknown>>(SETTINGS_KEY), textWordWrap: editorWordWrap(), textRuleLibraryPath: userTextRuleLibraryPath() };
      case "save_settings":
        await state.update(SETTINGS_KEY, requireObject(args.settings, "settings"));
        this.owner.broadcastSettings();
        return null;
      case "reset_settings":
        await state.update(SETTINGS_KEY, undefined);
        this.owner.broadcastSettings();
        return null;
      case "list_sessions":
        return isFolderKind(this.spec.kind) ? this.owner.listedFolderSessions() : this.owner.listSessions();
      case "find_session":
        return isFolderKind(this.spec.kind)
          ? findListed(this.owner.listedFolderSessions(), requireString(args.name, "session name"))
          : this.owner.findSession(requireString(args.name, "session name"));
      case "take_launch_spec":
        return null;
      case "save_session": {
        if (!isFolderKind(this.spec.kind)) {
          await this.owner.saveSession(args.session);
          return null;
        }
        const session = parseFolderSession(args.session);
        await this.owner.updateSessions(sessions => upsertForMachine(sessions, { ...session }, this.owner.host.machine(), () => randomHex(8)).map(parseFolderSession));
        return null;
      }
      case "delete_session": {
        const id = requireString(args.id, "session ID");
        if (isFolderKind(this.spec.kind)) await this.owner.updateSessions(sessions => sessions.filter(session => session.id !== id));
        else await this.owner.deleteSession(id);
        return null;
      }
      default:
        throw unsupportedCommand(command);
    }
  }

  /**
   * Folders the helper can read for this comparison: local folders as they are, virtual-workspace
   * folders as owned copies, refreshed whole (`"copy"`) or for the listed items.
   */
  private withLocalFolders<T>(folders: readonly string[], update: "copy" | readonly string[], run: (local: string[]) => Promise<T>): Promise<T> {
    if (folders.every(folder => !folder || this.owner.files.isLocal(folder))) return run([...folders]);
    return this.copyLease.run(async () => run(await this.localFolders(folders, update)));
  }

  /** `folders` are in `COPY_SIDES` order; empty ones stay empty. */
  private async localFolders(folders: readonly string[], update: "copy" | readonly string[]): Promise<string[]> {
    const files = this.owner.files;
    const copies = this.owner.host.folderCopies;
    if (!copies) throw new UnavailableError((await this.owner.folderUnsupported(folders)) ?? "Folder comparison needs folders on disk.");
    const virtual = (folder: string) => Boolean(folder) && !files.isLocal(folder);
    return vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title: "CompareCraft: reading folders for comparison", cancellable: true
    }, async (progress, token) => {
      const report: CopyProgress = {
        report: (count, bytes) => progress.report({ message: `${count} files (${Math.round(bytes / 1024)} KB)` }),
        cancelled: () => token.isCancellationRequested || this.copyLease.closed
      };
      if (update !== "copy") {
        // Folders on disk and snapshots aren't refreshed; their (empty) copy folders stand in for them here.
        await copies.refresh(this.copyOwner, folders.map((folder, index) => virtual(folder) && !isSnapshotPath(folder) ? folder : copies.side(this.copyOwner, COPY_SIDES[index]!)), update, report);
      }
      const local: string[] = [];
      for (const [index, folder] of folders.entries()) {
        const name = COPY_SIDES[index]!;
        // A snapshot file is copied whole (it holds the listing the helper compares).
        if (virtual(folder) && isSnapshotPath(folder)) local.push(await copies.file(this.copyOwner, `${name}-snapshot`, folder));
        else local.push(!virtual(folder) ? folder : update === "copy" ? await copies.copy(this.copyOwner, name, folder, report) : copies.side(this.copyOwner, name));
      }
      return local;
    });
  }

  /** Whether `file` is one this panel compares: inside a compared folder (not a snapshot), or one of its files. */
  private shows(file: string): boolean {
    if (!isAbsolutePath(file)) return false;
    if (!isFolderKind(this.spec.kind)) return this.spec.paths.some(item => item !== "" && samePath(item, file));
    return (this.folderRoots ?? this.spec.paths).some(root => root !== "" && !isSnapshotPath(root) && (samePath(root, file) || withinFolder(root, file)));
  }

  private notShown(file: string): Error {
    const snapshot = isFolderKind(this.spec.kind) ? (this.folderRoots ?? this.spec.paths).find(root => isSnapshotPath(root) && withinFolder(root, file)) : undefined;
    return new Error(snapshot ? `${basename(snapshot)} is a folder snapshot: it has no files to open.` : `${file} isn't part of this comparison.`);
  }

  /** Open With: runs external tool `index` (named `name`) on files of this panel; returns the command line. */
  private async runTool(p: Record<string, unknown>): Promise<string> {
    const host = this.owner.host;
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    const [left, right] = [text(p.left), text(p.right)];
    const files = Array.isArray(p.files) ? p.files.map(text).filter(Boolean) : [];
    const paths = [left, right, ...files].filter(Boolean);
    assertAllowed(host.denial("tools", [...this.spec.paths, ...paths]));
    if (!host.spawnTool) throw new UnavailableError("External tools can't run here.");
    const tool = typeof p.index === "number" ? host.externalTools()[p.index] : undefined;
    if (!tool || tool.name !== p.name) throw new Error("The external tools changed in the settings. Open the menu again.");
    const foreign = paths.find(file => !this.shows(file));
    if (foreign) throw this.notShown(foreign);
    const [program, ...args] = toolCommand(tool.command, left, right, files);
    if (!program) throw new Error(`The external tool "${tool.name}" has no command.`);
    const line = [program, ...args].join(" ");
    host.log(`Open With ${tool.name}: ${line}`);
    await host.spawnTool(program, args);
    return line;
  }

  private comparedFolders(command: string): string[] {
    if (!isFolderKind(this.spec.kind)) throw unsupportedCommand(command);
    if (!this.folderRoots) throw new Error("Compare the folders first.");
    return this.folderRoots;
  }

  private fsFor(file: string): OpsFs {
    const storage = this.owner.host.folderStorage;
    return isUriString(file) || !storage.disk ? storage.provider : storage.disk;
  }

  private async itemInfo(file: string): Promise<ItemInfo> {
    const stat = await this.fsFor(file).lstat(file).catch(() => undefined);
    if (!stat) return { exists: false, dir: false, size: 0, modified: null, mode: 0 };
    const dir = stat.type === "folder";
    return { exists: true, dir, size: dir ? 0 : stat.size, modified: stat.mtime, mode: stat.mode ?? 0o666 };
  }

  /** Asks once before copies or moves write outside the compared folders, unless the folder was chosen in VS Code. */
  private async approveTargets(targets: readonly string[], verb: "Copy" | "Move"): Promise<void> {
    const pending = targets.filter(target => !this.approved.some(folder => samePath(folder, target) || withinFolder(folder, target)));
    if (!pending.length) return;
    const folder = commonFolder(pending.map(target => dirname(target)));
    const answer = await this.owner.host.confirm(
      `${verb} ${pending.length === 1 ? "an item" : `${pending.length} items`} into ${folder}?`, "This folder isn't one of the compared folders.", [verb]
    );
    if (answer !== verb) throw new CancelledError(`The ${verb.toLowerCase()}`);
    this.approved.push(folder);
  }

  /**
   * The folder view's file operations (desktop `execute_actions`). Each item succeeds or fails on its own, as in
   * the desktop app. Items with unsaved changes in VS Code are refused rather than saved; deleted items go to a
   * recycle bin where there is one, and otherwise only after the user agrees.
   */
  private async runActions(roots: string[], args: Record<string, unknown>): Promise<ActionResult[]> {
    const host = this.owner.host;
    assertAllowed(host.denial("files", roots));
    const { actions, outside } = parseFolderActions(args.actions, roots);
    if (!actions.length) return [];
    await this.approveTargets(outside, actions.every(action => action.op === "move") ? "Move" : "Copy");
    const useTrash = args.useTrash !== false;
    // Backups follow VS Code settings (comparecraft.backups.*), never the request.
    const backups = host.backups();
    const unsaved = this.owner.unsavedPaths();
    const snapshots = roots.filter(isSnapshotPath);
    const areas = [...roots, ...this.approved];
    let permanently: boolean | undefined;
    return this.withProgress(progressTitle(actions), async progress => {
      const done = { files: 0, bytes: 0 };
      let start = { ...done };
      const ctx: OpsContext = {
        fsFor: file => this.fsFor(file),
        rootOf: file => areas.find(area => samePath(area, file) || withinFolder(area, file)),
        backup: async file => {
          if (backups && (await this.fsFor(file).lstat(file))?.type === "file") await saveBackup(this.fsFor(file), file, backupPath(file, backups.kind, backups.folder));
        },
        discard: async file => {
          const fs = this.fsFor(file);
          if (useTrash) {
            if (await fs.trash(file)) return;
            if (permanently === undefined) {
              const all = actions.length > 1 ? ["Delete All Permanently"] : [];
              const answer = await host.confirm(`${basename(file)} can't be moved to a recycle bin here. Delete it permanently?`, file, ["Delete Permanently", ...all]);
              if (answer === "Delete All Permanently") permanently = true;
              else if (answer !== "Delete Permanently") permanently = false;
            }
            if (permanently === false) throw new Error(`${basename(file)} wasn't deleted: it can't be moved to a recycle bin here.`);
          }
          await fs.remove(file);
        },
        progress: {
          report: (files, bytes) => {
            Object.assign(done, { files: start.files + files, bytes: start.bytes + bytes });
            progress.report(done.files, done.bytes);
          },
          cancelled: progress.cancelled
        }
      };
      const results: ActionResult[] = [];
      for (const action of actions) {
        start = { ...done };
        try {
          if (progress.cancelled()) throw new CancelledError();
          const paths = "from" in action && action.from ? [action.from, action.to] : [action.to];
          const snapshot = snapshots.find(file => paths.some(item => samePath(file, item) || withinFolder(file, item)));
          if (snapshot) throw new Error(`${basename(snapshot)} is a folder snapshot: it has no files to copy and can't be changed.`);
          const blocked = action.op === "mkdir" ? undefined : unsaved.find(file => paths.some(item => samePath(item, file) || withinFolder(item, file)));
          if (blocked) throw new Error(`${basename(blocked)} has unsaved changes in VS Code. Save or revert them, then try again.`);
          await perform(ctx, action);
          results.push({ rel: action.rel, op: action.op, ok: true });
        } catch (error) {
          results.push({ rel: action.rel, op: action.op, ok: false, error: errorText(error) });
        }
      }
      const failed = results.filter(result => !result.ok).length;
      host.log(`${progressTitle(actions)}: ${results.length - failed} of ${results.length} item(s) done in ${roots.filter(Boolean).join(" and ")}.`);
      return results;
    });
  }

  /**
   * Reports through the helper (desktop `make_report`). Virtual files are reported from temporary copies and the
   * report names the originals. "browser" shows the report; "file:<path>" writes it where this panel's Save
   * dialog was answered.
   */
  private async makeReport(args: Record<string, unknown>): Promise<string> {
    const host = this.owner.host;
    assertAllowed(host.denial("reports"));
    const request = requireObject(args.request, "report request");
    const spec = requireObject(args.spec, "report settings");
    const target = requireString(args.target, "report target");
    const file = target.startsWith("file:") ? requireAbsolute(target.slice(5), "report file") : undefined;
    if (file === undefined && target !== "content" && target !== "browser") throw new Error(`Unknown report target: ${target}`);
    if (file !== undefined) {
      assertAllowed(host.denial("files", [file]));
      if (!this.saveTargets.has(pathKey(file))) throw new Error("Choose where to save the report in the Save As dialog.");
    }
    const helper = await this.owner.engine.helper();
    const { content, html } = helper?.supports("report.make") ? await this.helperReport(request, spec) : await this.engineReport(request, spec);
    if (file !== undefined) {
      await vscode.workspace.fs.writeFile(toUri(file), utf8(content));
      return file;
    }
    if (target === "browser") {
      await host.showReport({ content, html, title: typeof spec.title === "string" && spec.title.trim() ? spec.title.trim() : "CompareCraft Report" });
      return "";
    }
    return content;
  }

  /**
   * A report from the helper; virtual files are reported from local copies under their own names. It is a
   * job of the panel's copies: it makes file copies, and folder reports read the folder copies.
   */
  private helperReport(request: Record<string, unknown>, spec: Record<string, unknown>): Promise<{ content: string; html: boolean }> {
    return this.copyLease.run(async () => {
      const { request: local, names } = await this.localReportRequest(request);
      const made = await this.backendRequest<{ content: string; html: boolean }>("report.make", { request: local, spec });
      const content = names.reduce((text, [copy, original]) => made.html
        ? htmlForms(copy).reduce((html, form) => html.split(form).join(escapeHtml(original)), text)
        : text.split(copy).join(original), made.content);
      return { content, html: made.html };
    });
  }

  /** A report from the WebAssembly engine (no helper here, as in VS Code for the Web) of file contents read here. */
  private async engineReport(request: Record<string, unknown>, spec: Record<string, unknown>): Promise<{ content: string; html: boolean }> {
    const wasm = await this.owner.engine.wasm();
    if (!wasm.supports("report.makeData")) throw new UnavailableError("Reports need the CompareCraft helper (comparecraft-backend), which isn't installed here.");
    const files: { path: string; length: number; modified?: number }[] = [];
    const contents: Uint8Array[] = [];
    let total = 0;
    for (const file of new Set(reportFiles(request))) {
      const data = await this.owner.files.readFile(file);
      total += data.length;
      if (total > MAX_REPORT_BYTES) throw new Error(`These files are too large to report on here (${MAX_REPORT_BYTES / 2 ** 20} MB in all at most).`);
      const modified = (await this.owner.files.stat(file).catch(() => undefined))?.mtime;
      files.push({ path: file, length: data.length, ...(typeof modified === "number" ? { modified } : {}) });
      contents.push(data);
    }
    const data = new Uint8Array(total);
    contents.reduce((at, bytes) => (data.set(bytes, at), at + bytes.length), 0);
    const made = wasm.call<{ content: string; html: boolean }>("report.makeData", { request, spec, files }, data);
    const omitted = reportOmissions(request, spec);
    if (omitted.length) void vscode.window.showInformationMessage(`CompareCraft: without the helper, folder reports can't show ${omitted.join(" or ")}.`);
    return made;
  }

  /** The request with local copies of virtual files, and the copies' original names. */
  private async localReportRequest(request: Record<string, unknown>): Promise<{ request: Record<string, unknown>; names: [string, string][] }> {
    const names: [string, string][] = [];
    const copies = this.owner.host.folderCopies;
    const virtual = (file: unknown): file is string => typeof file === "string" && file !== "" && !this.owner.files.isLocal(file);
    const local = async (file: unknown, slot: string): Promise<unknown> => {
      if (!virtual(file)) return file;
      if (!copies) throw new UnavailableError("Reports of these files need the CompareCraft helper.");
      const copy = await copies.file(this.copyOwner, slot, file);
      names.push([copy, file]);
      return copy;
    };
    switch (request.type) {
      case "pair":
        return { request: { ...request, left: await local(request.left, "report-left"), right: await local(request.right, "report-right") }, names };
      case "files": {
        if (!Array.isArray(request.files)) throw new Error("Invalid report files.");
        const files: unknown[] = [];
        for (const [index, item] of request.files.entries()) {
          if (!Array.isArray(item)) throw new Error("Invalid report files.");
          files.push([item[0], await local(item[1], `report-${index}-left`), await local(item[2], `report-${index}-right`)]);
        }
        return { request: { ...request, files }, names };
      }
      case "folder": {
        // Columns such as CRC read the files: virtual folders are read from this panel's copies.
        const bases = { leftBase: request.leftBase, rightBase: request.rightBase };
        const sides = { leftBase: "left", rightBase: "right" } as const;
        const localBases: Record<string, unknown> = {};
        for (const key of ["leftBase", "rightBase"] as const) {
          const base = bases[key];
          if (virtual(base) && copies) {
            localBases[key] = copies.side(this.copyOwner, sides[key]);
            names.push([localBases[key] as string, base]);
          } else localBases[key] = base;
        }
        return { request: { ...request, ...localBases }, names };
      }
      default:
        throw new Error("Invalid report request.");
    }
  }

  /** The folders of the latest tree comparison, listed, for item refreshes. */
  private listed: { left: string; right: string; trees: [FolderTree, FolderTree] } | undefined;

  /**
   * Lists folders (or reads snapshot files) and compares the contents of the given pairs of them, for the
   * WebAssembly engine's tree methods.
   */
  private async listFolders(folders: readonly string[], options: Record<string, unknown>, pairs: readonly (readonly [number, number])[], title: string) {
    const files = this.owner.files;
    const wasm = await this.owner.engine.wasm();
    const now = Date.now();
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `CompareCraft: ${title}`, cancellable: true }, async (progress, token) => {
      const report: CopyProgress = {
        report: (count, bytes) => progress.report({ message: `${count} files${bytes ? ` (${Math.round(bytes / 1024)} KB)` : ""}` }),
        cancelled: () => token.isCancellationRequested
      };
      const trees: FolderTree[] = [];
      for (const folder of folders) trees.push(await this.owner.listSide(folder, report, now));
      const verdicts: Record<string, number>[] = [];
      for (const [a, b] of pairs) {
        verdicts.push(await pairVerdicts(files, trees[a]!, trees[b]!, typeof options.criteria === "string" ? options.criteria : "timesize",
          { ignoreCase: options.ignoreCaseNames === true, flatten: options.flatten === true },
          (x, y) => wasm.call<number>("quick.compareData", { mode: "rules" }, x, y), report));
      }
      return { trees, verdicts, now };
    });
  }

  private async compareTrees(left: string, right: string, options: Record<string, unknown>): Promise<{ root: unknown }> {
    const treeOptions = await this.owner.treeOptions(options);
    const { trees, verdicts, now } = await this.listFolders([left, right], treeOptions, [[0, 1]], "reading folders for comparison");
    this.listed = { left, right, trees: [trees[0]!, trees[1]!] };
    return (await this.owner.engine.wasm()).call("folder.compareTrees", { left: trees[0], right: trees[1], options: treeOptions, now, verdicts: verdicts[0] });
  }

  private async compareTreeItems(left: string, right: string, rels: string[], options: Record<string, unknown>): Promise<unknown> {
    const treeOptions = await this.owner.treeOptions(options);
    if (!this.listed || !samePath(this.listed.left, left) || !samePath(this.listed.right, right)) await this.compareTrees(left, right, options);
    const files = this.owner.files;
    const wasm = await this.owner.engine.wasm();
    const quiet: CopyProgress = { report: () => undefined, cancelled: () => false };
    const [l, r] = this.listed!.trees;
    const trees: [FolderTree, FolderTree] = [await refreshTree(files, l, rels, quiet), await refreshTree(files, r, rels, quiet)];
    this.listed = { left, right, trees };
    const verdicts = await pairVerdicts(files, trees[0], trees[1], typeof treeOptions.criteria === "string" ? treeOptions.criteria : "timesize",
      { ignoreCase: treeOptions.ignoreCaseNames === true, flatten: treeOptions.flatten === true, rels },
      (x, y) => wasm.call<number>("quick.compareData", { mode: "rules" }, x, y), quiet);
    return wasm.call("folder.compareTreeItems", { left: trees[0], right: trees[1], rels, options: treeOptions, now: Date.now(), verdicts });
  }

  private async mergeTrees(left: string, right: string, base: string, output: string, options: Record<string, unknown>): Promise<unknown> {
    const treeOptions = await this.owner.treeOptions(options);
    // An output that is also an input is that input's listing; a missing one has no files yet.
    const input = output ? [left, right].findIndex(folder => samePath(folder, output)) : -1;
    const listOutput = input < 0 && Boolean(output) && (await this.owner.files.stat(output))?.type === "folder";
    const folders = [left, right, ...(base ? [base] : []), ...(listOutput ? [output] : [])];
    const pairs: [number, number][] = base ? [[0, 1], [0, 2], [1, 2]] : [[0, 1]];
    const { trees, verdicts, now } = await this.listFolders(folders, treeOptions, pairs, "reading folders for the merge");
    const outputTree = input >= 0 ? trees[input] : listOutput ? trees[folders.length - 1] : undefined;
    return (await this.owner.engine.wasm()).call("folder.mergeTrees", {
      left: trees[0], right: trees[1], ...(base ? { base: trees[2] } : {}), ...(outputTree ? { output: outputTree } : {}),
      options: treeOptions, now, verdicts: { leftRight: verdicts[0], leftBase: verdicts[1] ?? {}, rightBase: verdicts[2] ?? {} }
    });
  }

  /** Shows a cancellable notification once an operation takes longer than a moment. */
  private async withProgress<T>(title: string, run: (progress: CopyProgress) => Promise<T>): Promise<T> {
    let cancelled = false;
    let show: ((message: string) => void) | undefined;
    let finish = () => {};
    const finished = new Promise<void>(resolve => { finish = resolve; });
    const timer = setTimeout(() => void vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title: `CompareCraft: ${title.toLowerCase()}`, cancellable: true
    }, async (progress, token) => {
      token.onCancellationRequested(() => { cancelled = true; });
      show = message => progress.report({ message });
      await finished;
    }), 1000);
    try {
      return await run({
        report: (files, bytes) => show?.(`${files} files (${Math.round(bytes / 1024)} KB)`),
        cancelled: () => cancelled
      });
    } finally {
      clearTimeout(timer);
      finish();
    }
  }

  private async loadText(file: string): Promise<TextFileResult> {
    let document: vscode.TextDocument | undefined;
    try {
      document = await vscode.workspace.openTextDocument(toUri(file));
    } catch (error) {
      // Binary or very large files: show them read-only with the desktop decoder.
      this.owner.host.log(`VS Code cannot open ${file} as text (${errorText(error)}); loading it read-only.`);
    }
    if (!document) {
      this.guard.forget(file);
      const result = await this.backendRequest<TextFileResult>("text.load", { path: file });
      return { ...result, readOnly: true };
    }
    const text = document.getText();
    this.guard.remember(file, text);
    this.watch(file);
    const info = await this.owner.files.stat(file).catch(() => undefined);
    // Restricted Mode and read-only file systems show the side read-only; saving is also refused below.
    const readOnly = !info || info.readOnly || Boolean(this.owner.host.denial("save", [file]));
    return textFileFromBuffer(file, text, eolOf(document), { size: info?.size ?? utf8(text).length, modified: info?.mtime ?? null, readOnly });
  }

  /**
   * Writes a side through its VS Code document so undo, dirty state, and save participants
   * behave as for any editor edit. Rejects when the document changed after this side loaded it.
   */
  private async saveText(args: Record<string, unknown>): Promise<unknown> {
    const file = requireAbsolute(args.path);
    assertAllowed(this.owner.host.denial("save", [file]));
    const lines = requireLines(args.lines, "lines");
    const finalNewline = args.finalNewline !== false;
    const key = pathKey(file);
    const existing = await this.owner.files.stat(file);
    if (existing && existing.type !== "file") throw new Error(`${file} is not a file.`);
    if (existing?.readOnly) throw new Error(`${basename(file)} is read-only.`);
    this.saving.add(key);
    try {
      if (!existing) {
        const text = joinLines(lines, args.eol === "CRLF" ? "\r\n" : "\n", finalNewline);
        await this.owner.files.create(file, utf8(text));
        this.guard.remember(file, text);
        this.watch(file);
      } else {
        const uri = toUri(file);
        const document = await vscode.workspace.openTextDocument(uri);
        const current = document.getText();
        // The merge view never shows the result file's buffer, so it must not replace unsaved edits made there.
        if (this.spec.kind === "merge" && document.isDirty) {
          throw new Error(`${basename(file)} has unsaved changes in another VS Code editor. Save or revert them there, then Refresh this merge before saving.`);
        }
        if (this.guard.has(file)) this.guard.assertUnchanged(file, current);
        else if (document.isDirty) throw new Error(`${basename(file)} has unsaved changes in VS Code. Save or revert them there first.`);
        const text = joinLines(lines, eolOf(document), finalNewline);
        if (text !== current) {
          const edit = new vscode.WorkspaceEdit();
          edit.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(current.length)), text);
          // Read-only documents can accept the request without changing.
          if (!(await vscode.workspace.applyEdit(edit)) || document.getText() !== text) throw new Error(`VS Code rejected the edit to ${file}.`);
        }
        if (document.isDirty && !(await document.save())) throw new Error(`VS Code could not save ${file}.`);
        const saved = document.getText();
        this.guard.remember(file, saved);
        this.watch(file);
        // Save participants (for example format on save) may change the text; show the result.
        if (saved !== text) this.deferred.push(() => this.postEvent("file-changed", file));
      }
    } finally {
      this.saving.delete(key);
    }
    const info = await this.owner.files.stat(file);
    return { path: file, exists: true, isDir: false, size: info?.size ?? 0, modified: info?.mtime ?? null, kind: "file" };
  }

  private watch(file: string): void {
    const key = pathKey(file);
    if (this.watchers.has(key)) return;
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(toUri(dirname(file)), basename(file)));
    const check = () => void this.checkDisk(file);
    watcher.onDidChange(check);
    watcher.onDidCreate(check);
    this.watchers.set(key, watcher);
  }

  private async checkDisk(file: string): Promise<void> {
    if (this.saving.has(pathKey(file))) return;
    try {
      this.documentChanged(await vscode.workspace.openTextDocument(toUri(file)));
    } catch {
      /* not readable as text right now; the next change or a reload reports it */
    }
  }

  private documentChanged(document: vscode.TextDocument): void {
    if (document.uri.scheme === "untitled") return;
    const file = pathOf(document.uri);
    if (this.saving.has(pathKey(file))) return;
    for (const changed of this.guard.changed(file, document.getText())) this.postEvent("file-changed", changed);
  }

  private disposed(): void {
    this.isDisposed = true;
    clearTimeout(this.completionTimer);
    this.owner.releaseOrigins(this);
    void this.copyLease.close().catch(error => this.owner.host.log(`Could not remove folder copies: ${errorText(error)}`));
    for (const disposable of [...this.disposables, ...this.watchers.values()]) disposable.dispose();
    this.watchers.clear();
    if (!this.owner.isDisposing && (this.dirty[0] || this.dirty[1])) {
      void (this.spec.kind === "merge" ? this.owner.offerMergedText(this.spec) : this.owner.offerRestore(this.spec));
    }
  }
}

/** Rewrites helper error messages that name folder copies to name the original folders. */
function mapFolderErrors<T>(result: T, local: readonly string[], original: readonly string[]): T {
  const replacements = local.map((folder, index) => [folder, original[index]!] as const).filter(([folder, source]) => folder !== source);
  if (!replacements.length) return result;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (isObject(value)) {
      for (const [key, item] of Object.entries(value)) {
        if (key === "error" && typeof item === "string") {
          value[key] = replacements.reduce((text, [folder, source]) => text.split(folder).join(source), item);
        } else visit(item);
      }
    }
  };
  visit(result);
  return result;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
}

/** How `text` can appear in HTML: as is, or with special characters as named or numeric entities. */
function htmlForms(text: string): string[] {
  const named = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  return [...new Set([named, escapeHtml(text), text])];
}

function requireCount(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid ${name}.`);
  return value;
}

function optionalString(value: unknown, name: string): string | null {
  if (value === undefined || value === null) return null;
  return requireString(value, name);
}
