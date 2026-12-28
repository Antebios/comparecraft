import { createEffect } from "solid-js";
import { render } from "solid-js/web";
import App from "./App";
import { setHost, type Host } from "./host";
import { activate, openTab, state } from "./store";
import { setSetting } from "./settings";
import { commandsFor } from "./commands";
import type { Session, ViewKind } from "./api";
import "./styles.css";

// Keep the editor callbacks and buffer contents inside this document.
function pendingChanges(scope?: string) {
  return state.tabs.flatMap((tab, index) => {
    if (!tab.dirty || (scope && tab.id !== scope)) return [];
    const commands = commandsFor(tab.id);
    const targets = tab.kind === "text"
      ? [{ command: "save-left", label: "Left", path: tab.paths[0] },
         { command: "save-right", label: "Right", path: tab.saveTarget || tab.paths[1] }]
      : tab.kind === "merge"
        ? [{ command: "save", label: "Merge output", path: tab.output || tab.paths[3] }]
        : [{ command: "save", label: "Text editor", path: tab.paths[0] }];
    const changes = targets.flatMap(target => {
      const action = commands.find(c => c.id === target.command);
      if (!action || action.enabled?.() === false) return [];
      return [{
        id: `${tab.id}:${target.command}`,
        label: `Tab ${index + 1} · ${target.label}`,
        path: target.path || "Choose a new file…",
        save: action.run,
      }];
    });
    if (tab.pendingEdit || !changes.length) {
      throw new Error(`Finish or cancel the edit in CompareCraft tab ${index + 1} before closing.`);
    }
    return changes;
  });
}

async function reviewChanges(port: MessagePort, requestId: number, scope: string | undefined, selected: string[]) {
  try {
    let error: string | undefined;
    for (const id of selected) {
      const change = pendingChanges(scope).find(item => item.id === id);
      if (!change) throw new Error("The comparison changed. Cancel and review the changes again.");
      await change.save();
      if (pendingChanges(scope).some(item => item.id === id)) {
        error = `Could not save ${change.path}. The save was cancelled or failed. Your unsaved edits are still open.`;
        break;
      }
    }
    const items = pendingChanges(scope).map(({ id, label, path }) => ({ id, label, path }));
    port.postMessage({ command: "reviewResult", requestId, items, error });
  } catch (error) {
    port.postMessage({ command: "reviewResult", requestId, error: error instanceof Error ? error.message : String(error) });
  }
}

// One isolated document per desktop workspace. No native APIs or shared browser storage.
function mount(port: MessagePort) {
  const requests = new Map<number, { ok: (result: unknown) => void; fail: (reason: string) => void }>();
  let sequence = 0;
  function request<T>(command: string, args: unknown = {}): Promise<T> {
    const id = ++sequence;
    const data = JSON.parse(JSON.stringify(args));
    return new Promise((resolve, reject) => {
      requests.set(id, { ok: result => resolve(result as T), fail: reject });
      port.postMessage({ id, command, args: data });
    });
  }
  port.onmessage = ({ data }) => {
    if (data.command === "reviewChanges") {
      void reviewChanges(port, data.requestId, data.scope, data.selected);
      return;
    }
    if (data.command === "theme") {
      if (data.value === "light" || data.value === "dark") setSetting("theme", data.value);
      return;
    }
    if (data.command === "openComparison") {
      const { id, paths, kind }: { id: string; paths: string[]; kind: ViewKind } = data.input;
      if (kind === "home") activate("home");
      else if (state.tabs.some(tab => tab.id === id)) activate(id);
      else openTab({ id, kind, paths });
      return;
    }
    const callback = requests.get(data.id);
    if (!callback) return;
    requests.delete(data.id);
    if (data.error) callback.fail(data.error);
    else callback.ok(data.result);
  };
  const sessions = new Map<string, Session>();
  let settings: Record<string, unknown> = { workspaceLoad: "none", workspaceSave: "none", tabSingleCloseWindow: true };
  const unavailable = () => Promise.reject(new Error("This operation is not available inside Tycho."));
  const host: Host = {
    name: "tycho",
    capabilities: () => ({
      desktop: false, revealInOS: false, restricted: false, reports: true, tools: [], openInOS: false,
      folderOps: { change: false, trash: false, times: false, attributes: false, windows: false, sync: false, merge: false, snapshots: false },
    }),
    invoke: async <T,>(command: string, args?: unknown): Promise<T> => {
      const a = (args ?? {}) as { session: Session; id: string; name: string; settings: Record<string, unknown> };
      switch (command) {
        case "take_launch_spec":
          port.postMessage({ command: "ready" });
          return null as T;
        case "load_settings": return settings as T;
        case "save_settings": settings = a.settings; return undefined as T;
        case "list_sessions": return [...sessions.values()] as T;
        case "find_session": return ([...sessions.values()].find(s => s.saved && s.name.toLowerCase() === a.name.toLowerCase()) ?? null) as T;
        case "save_session": sessions.set(a.session.id, a.session); return undefined as T;
        case "delete_session": sessions.delete(a.id); return undefined as T;
        case "load_text_rule_profiles": return { schemaVersion: 1, revision: 0, profiles: [], shared: false } as T;
        default: return request<T>(command, args);
      }
    },
    ask: text => request("ask", { text }),
    message: text => request("message", { text }),
    open: (async () => {
      try {
        return await request<string | null>("open");
      } catch (error) {
        await request("message", { text: String(error) });
        return null;
      }
    }) as Host["open"],
    save: async () => {
      try {
        return await request<string | null>("output");
      } catch (error) {
        await request("message", { text: String(error) });
        return null;
      }
    },
    readText: () => request("clipboardRead"),
    writeText: text => request("clipboardWrite", { text }),
    openUrl: unavailable, openPath: unavailable, revealItemInDir: unavailable,
    listen: async () => () => {},
    window: () => ({ close: () => request("close"), onCloseRequested: async () => () => {} }),
    reviewTab: tabId => request<boolean>("reviewTab", { tabId }),
    comparisonSettings: () => request("comparisonSettings"),
    compareDiskBytes: (left, right) => request("compareDiskBytes", { left, right }),
    loadPatch: path => request("loadPatch", { path }),
  };
  setHost(host);
  render(() => {
    createEffect(() => port.postMessage({ command: "dirty", value: state.tabs.some(t => t.dirty) }));
    createEffect(() => port.postMessage({
      command: "tabs", selected: state.active, ids: state.tabs.map(tab => tab.id),
    }));
    return <App />;
  }, document.getElementById("root")!);
}

window.addEventListener("message", function start(event) {
  if (event.source !== parent || !event.ports[0] || event.data?.type !== "tycho-comparecraft") return;
  window.removeEventListener("message", start);
  mount(event.ports[0]);
});
