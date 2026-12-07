import { render } from "solid-js/web";
import App from "../../src/App";
import { setHost, type FileDropEvent } from "../../src/host";
import type { EventCallback, EventName } from "@tauri-apps/api/event";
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
    // ?movedTab=<json> opens the page as a window a tab was dragged into; moving a tab out records it.
    if (cmd === "take_moved_tab") {
      const moved = new URLSearchParams(location.search).get("movedTab");
      return moved ? JSON.parse(moved) : null;
    }
    if (cmd === "move_tab_to_new_window") {
      const target = window as Window & { __comparecraftMovedTabs?: unknown[] };
      (target.__comparecraftMovedTabs ??= []).push(structuredClone(args));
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
