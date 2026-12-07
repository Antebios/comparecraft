import { render } from "solid-js/web";
import App from "../../src/App";
import { setHost, type FileDropEvent } from "../../src/host";
import type { EventCallback, EventName } from "@tauri-apps/api/event";
import type { Session } from "../../src/api";
import "../../src/styles.css";

setHost({
  name: "tauri",
  listFontFamilies: async () => {
    const response = await fetch("/test-fonts");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    return data;
  },
  invoke: async (cmd, args) => {
    if (cmd === "take_launch_spec") {
      const spec = new URLSearchParams(location.search).get("spec");
      return spec ? JSON.parse(spec) : null;
    }
    // Seeded sessions live in this page only, so parallel tests sharing the server never see each
    // other's. A test seeds them with an init script that sets window.__comparecraftSessions, or (to
    // survive a reload while previewing by hand) with sessionStorage["comparecraft-test-sessions"].
    // Unseeded pages pass session commands to the server, where tests may intercept them.
    const page = window as Window & { __comparecraftSessions?: Session[] };
    const stored = sessionStorage.getItem("comparecraft-test-sessions");
    if (!page.__comparecraftSessions && stored) page.__comparecraftSessions = JSON.parse(stored) as Session[];
    const sessions = page.__comparecraftSessions;
    if (sessions && cmd === "list_sessions") return structuredClone(sessions);
    if (sessions && cmd === "save_session") {
      const session = (args as { session: Session }).session;
      page.__comparecraftSessions = [...sessions.filter((s) => s.id !== session.id), session];
    }
    if (sessions && cmd === "delete_session") {
      page.__comparecraftSessions = sessions.filter((s) => s.id !== (args as { id: string }).id);
      return null;
    }
    const response = await fetch("/test-invoke", { method: "POST", body: JSON.stringify({ cmd, args }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    return data;
  },
  listen: async <Payload,>(name: EventName, handler: EventCallback<Payload>) => {
    const receive = (message: Event) => {
      const detail = (message as CustomEvent<{ name: string; payload: Payload }>).detail;
      if (detail.name === name) handler({ event: name, id: 0, payload: detail.payload });
    };
    window.addEventListener("comparecraft-test-event", receive);
    return () => window.removeEventListener("comparecraft-test-event", receive);
  },
  ask: async (text) => {
    const target = window as Window & { __comparecraftAskResult?: boolean };
    const detail = { text, result: target.__comparecraftAskResult ?? true };
    window.dispatchEvent(new CustomEvent("comparecraft-test-ask", { detail }));
    return detail.result;
  },
  message: async (text) => {
    window.dispatchEvent(new CustomEvent("comparecraft-test-message", { detail: { text } }));
    return "Ok";
  },
  open: async () => null,
  save: async () => null,
  readText: async () => "",
  writeText: async (text: string) => { (window as unknown as { clipboardText?: string }).clipboardText = text; },
  openUrl: async () => {},
  openPath: async () => {},
  revealItemInDir: async () => {},
  window: () => ({ close: async () => {}, onCloseRequested: async () => () => {} }),
  onFileDrop: async (handler) => {
    const receive = (e: Event) => handler((e as CustomEvent<FileDropEvent>).detail);
    window.addEventListener("comparecraft-test-drop", receive);
    return () => window.removeEventListener("comparecraft-test-drop", receive);
  },
});

render(() => <App />, document.getElementById("root")!);
