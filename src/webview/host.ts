// VS Code webview implementation of the shared UI host. Every privileged operation is a
// request to the extension, which validates it; the webview has no file system access.
import type { EventCallback, UnlistenFn } from "@tauri-apps/api/event";
import { createSignal } from "solid-js";
import type { FileDropEvent, FolderOps, Host, HostCapabilities } from "../host";

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

export const vscode = acquireVsCodeApi();

type Pending = { resolve: (value: unknown) => void; reject: (reason: unknown) => void };
// Until the extension answers, offer nothing it might refuse.
const NO_FOLDER_OPS: FolderOps = { change: false, trash: false, times: false, attributes: false, windows: false, sync: false, merge: false, snapshots: false };
const [capabilities, setCapabilities] = createSignal<HostCapabilities>({ desktop: false, revealInOS: false, restricted: false, reports: false, folderOps: NO_FOLDER_OPS, tools: [], openInOS: false });
const pending = new Map<number, Pending>();
const listeners = new Map<string, Set<EventCallback<unknown>>>();
let nextId = 1;

window.addEventListener("message", (event: MessageEvent) => {
  const m = event.data as { type?: string; id?: number; ok?: boolean; result?: unknown; error?: string; event?: string; payload?: unknown };
  if (m?.type === "response" && typeof m.id === "number") {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m.result);
    else p.reject(m.error ?? "Request failed");
  } else if (m?.type === "event" && typeof m.event === "string") {
    // Trust can be granted while the panel is open.
    if (m.event === "host-capabilities") {
      const next = parseCapabilities(m.payload);
      if (next) setCapabilities(next);
    }
    for (const handler of listeners.get(m.event) ?? []) handler({ event: m.event as never, id: 0, payload: m.payload });
  }
});

export function request<T>(method: string, params?: unknown): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    try {
      vscode.postMessage({ type: "request", id, method, params });
    } catch {
      // Reactive store proxies cannot be structured-cloned; send a plain copy instead.
      try {
        vscode.postMessage({ type: "request", id, method, params: params === undefined ? undefined : JSON.parse(JSON.stringify(params)) });
      } catch (e) {
        pending.delete(id);
        reject(`Cannot send ${method} to VS Code: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  });
}

function parseCapabilities(value: unknown): HostCapabilities | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  const ops = (v.folderOps && typeof v.folderOps === "object" ? v.folderOps : {}) as Record<string, unknown>;
  const folderOps = Object.fromEntries(Object.keys(NO_FOLDER_OPS).map((key) => [key, ops[key] === true])) as unknown as FolderOps;
  const tools = Array.isArray(v.tools) ? v.tools.filter((name): name is string => typeof name === "string") : [];
  return { desktop: v.desktop === true, revealInOS: v.revealInOS === true, restricted: v.restricted === true, reports: v.reports === true, folderOps, tools, openInOS: v.openInOS === true };
}

/** Asks the extension what this panel may offer (desktop app, file manager, folder copies, Restricted Mode). */
export async function loadCapabilities(): Promise<void> {
  // Without a usable answer the panel keeps offering nothing the extension might refuse.
  const next = parseCapabilities(await request<unknown>("capabilities").catch(() => undefined));
  if (next) setCapabilities(next);
}

let stateTimer: number | undefined;
let lastState: unknown;
/** Debounced: view state is mirrored for reload restore and lossless close. */
function publishState(state: unknown) {
  lastState = JSON.parse(JSON.stringify(state));
  clearTimeout(stateTimer);
  stateTimer = window.setTimeout(() => {
    vscode.setState(lastState);
    vscode.postMessage({ type: "state", state: lastState });
  }, 250);
}

const dialogOptions = (options: unknown) => (typeof options === "string" ? { title: options } : options ?? {});

const URI_TYPES = ["application/vnd.code.uri-list", "resourceurls", "text/uri-list"];
const isFileDrag = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].some((t) => t === "Files" || URI_TYPES.includes(t));

/** URIs of items dragged from VS Code (Explorer, editor tabs) or a file manager that shares them. */
function droppedUris(data: DataTransfer): string[] {
  for (const type of URI_TYPES) {
    const raw = data.getData(type);
    if (!raw) continue;
    if (type !== "text/uri-list") {
      try {
        const list = JSON.parse(raw);
        if (Array.isArray(list)) return list.filter((u): u is string => typeof u === "string");
      } catch {
        continue;
      }
    }
    return raw.split(/\r?\n/).map((u) => u.trim()).filter((u) => u && !u.startsWith("#"));
  }
  return [];
}

/**
 * Drops reach the webview as browser drag events. VS Code passes items dragged from its Explorer or
 * editor tabs (with Shift held) as URIs, which the extension turns into paths; files dropped from the
 * system file manager arrive without paths, so they are reported with an empty list.
 */
async function onFileDrop(handler: (event: FileDropEvent) => void): Promise<() => void> {
  let depth = 0;
  const enter = (e: DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    if (depth++ === 0) handler({ type: "enter", x: e.clientX, y: e.clientY });
  };
  const over = (e: DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    handler({ type: "over", x: e.clientX, y: e.clientY });
  };
  const leave = (e: DragEvent) => {
    if (!isFileDrag(e) || --depth > 0) return;
    depth = 0;
    handler({ type: "leave", x: 0, y: 0 });
  };
  const drop = (e: DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    depth = 0;
    const uris = e.dataTransfer ? droppedUris(e.dataTransfer) : [];
    const at = { x: e.clientX, y: e.clientY };
    if (!uris.length) return handler({ type: "drop", paths: [], ...at });
    request<string[]>("dropPaths", { uris }).then(
      (paths) => handler({ type: "drop", paths, ...at }),
      (error) => {
        handler({ type: "leave", x: 0, y: 0 });
        void request("message", { message: `Cannot open the dropped items: ${error instanceof Error ? error.message : String(error)}`, kind: "error" });
      },
    );
  };
  const events = { dragenter: enter, dragover: over, dragleave: leave, drop } as const;
  for (const [name, fn] of Object.entries(events)) document.addEventListener(name, fn as EventListener);
  return () => {
    for (const [name, fn] of Object.entries(events)) document.removeEventListener(name, fn as EventListener);
  };
}

export const vscodeHost: Host = {
  name: "vscode",
  capabilities,
  folderComparisonOnly: true,
  openDesktopFolder: () => request("desktopFolder"),
  openDesktopSession: () => request("desktopSession"),
  invoke: (cmd, args) => request("invoke", { cmd, args: args ?? {} }),
  listen: async <T>(event: string, handler: EventCallback<T>): Promise<UnlistenFn> => {
    const set = listeners.get(event) ?? new Set();
    listeners.set(event, set);
    const h = handler as EventCallback<unknown>;
    set.add(h);
    return () => void set.delete(h);
  },
  ask: (message, options) => request("ask", { message, ...dialogOptions(options) }),
  message: (message, options) => request("message", { message, ...dialogOptions(options) }),
  open: ((options) => request("open", options ?? {})) as Host["open"],
  save: (options) => request("save", options ?? {}),
  readText: () => request("clipboard.read"),
  writeText: (text) => request("clipboard.write", { text }),
  openUrl: (url) => request("openUrl", { url: String(url) }),
  openPath: (path) => request("openPath", { path }),
  revealItemInDir: (path) => request("reveal", { path: Array.isArray(path) ? path[0] : path }),
  window: () => ({
    close: () => request("close"),
    onCloseRequested: async () => () => {},
  }),
  onFileDrop,
  unsupportedFolderOptions: () => request<{ unsupported: string[] }>("folderSupport").then((r) => r.unsupported),
  runTool: (tool) => request("runTool", tool),
  emit(event, payload) {
    if (event === "text-state") publishState(payload);
  },
};
