import { ask, message, open as openDialog, save as saveDialog } from "../host";
import { createResource, createSignal, For, Show } from "solid-js";
import { api, errText, fmtTime, type Session, type ViewKind } from "../api";
import { PathBar } from "../components/common";
import { settings } from "../settings";
import { KIND_LABEL, openAuto, openSession, openTab, sessionsVersion, setSessionsVersion } from "../store";
import { dropTarget, openDropped, type DropItem } from "../fileDrop";

/** Session files are CompareCraft settings files that hold sessions only, so Import Settings reads them too. */
const SESSION_FILE_FILTER = [{ name: "CompareCraft session", extensions: ["json"] }];

const NEW_KINDS: { kind: ViewKind; icon: string; help: string }[] = [
  { kind: "folder", icon: "📁", help: "Compare two folder trees and copy, delete or sync items." },
  { kind: "sync", icon: "⇆", help: "Update or mirror one folder into another." },
  { kind: "fmerge", icon: "⑃", help: "Three-way merge of two changed folders against their common base." },
  { kind: "text", icon: "📝", help: "Line-by-line text diff with intraline highlights and editing." },
  { kind: "merge", icon: "🔀", help: "Three-way merge of left/right changes against a common base." },
  { kind: "table", icon: "▦", help: "Cell-by-cell comparison of CSV/TSV data with key columns." },
  { kind: "hex", icon: "⬡", help: "Byte-level comparison of binary files." },
  { kind: "picture", icon: "🖼", help: "Pixel comparison of images with blend and difference modes." },
];

export default function Home() {
  const [a, setA] = createSignal("");
  const [b, setB] = createSignal("");
  const [qcResult, setQcResult] = createSignal("");

  /** Optional "quick compare" verdict for two files before opening a view (Options › Startup). */
  async function compare() {
    setQcResult("");
    if (settings.quickCompareShow) {
      const [ia, ib] = await Promise.all([api.pathInfo(a()), api.pathInfo(b())]);
      if (ia.exists && ib.exists && !ia.isDir && !ib.isDir) {
        const code = await api.quickCompare(a(), b(), settings.quickCompareRules ? "rules" : "binary");
        const text: Record<number, string> = {
          1: "Files are binary same", 2: "Files are the same according to comparison rules", 11: "Files are binary different",
          12: "Files are similar (only unimportant differences)", 13: "Files are different",
        };
        setQcResult(text[code] ?? "Files could not be compared");
        const different = code >= 11 && code < 100;
        if (!(different && settings.quickCompareOpenIfDiff)) return;
      }
    }
    await openAuto([a(), b()]);
  }
  const [sessions, { refetch }] = createResource(sessionsVersion, () => api.listSessions());
  const saved = () => (sessions() ?? []).filter((s) => s.saved);
  const recent = () => (sessions() ?? []).filter((s) => !s.saved).sort((x, y) => y.modified - x.modified);

  async function remove(s: Session) {
    if (!(await ask(`Delete session "${s.name}"?`, { kind: "warning" }))) return;
    await api.deleteSession(s.id);
    setSessionsVersion((v) => v + 1);
    void refetch();
  }

  /** Writes one session to a file to share with someone else. */
  async function exportSession(s: Session): Promise<void> {
    const path = await saveDialog({ defaultPath: `${s.name}.json`, filters: SESSION_FILE_FILTER });
    if (!path) return;
    try {
      await api.exportSettings(path, null, [s.id]);
    } catch (e) {
      await message(`Could not export the session: ${errText(e)}`, { title: "Export Session", kind: "error" });
    }
  }

  /** Adds the sessions in a shared session (or settings) file as saved sessions; one already here is replaced after asking. */
  async function importSession(): Promise<void> {
    const path = await openDialog({ filters: SESSION_FILE_FILTER });
    if (typeof path !== "string") return;
    try {
      const { sessions: incoming } = await api.readSettingsFile(path);
      if (!incoming.length) return void (await message("The file has no sessions.", { title: "Import Session" }));
      const have = new Set((sessions() ?? []).map((x) => x.id));
      const clash = incoming.filter((x) => have.has(x.id)).map((x) => x.name);
      if (clash.length && !(await ask(`Replace the existing session(s) ${clash.join(", ")}?`, { title: "Import Session", kind: "warning" }))) return;
      await api.importSessions(incoming.map((x) => ({ ...x, saved: true })), false);
      setSessionsVersion((v) => v + 1);
      void refetch();
    } catch (e) {
      await message(`Could not import the session: ${errText(e)}`, { title: "Import Session", kind: "error" });
    }
  }

  const list = (items: Session[], empty: string) => (
    <Show when={items.length} fallback={<div class="muted small">{empty}</div>}>
      <ul class="session-list">
        <For each={items}>
          {(s) => (
            <li onDblClick={() => openSession(s)} title={s.paths.filter(Boolean).join("\n")}>
              <span class="s-kind">{KIND_LABEL[s.kind] ?? s.kind}</span>
              <span class="s-name" onClick={() => openSession(s)}>{s.name}</span>
              <span class="s-time muted small">{fmtTime(s.modified)}</span>
              <button class="icon-btn" title="Export this session to a file to share it" aria-label="Export session" onClick={() => void exportSession(s)}>⤴</button>
              <button class="icon-btn" title="Delete session" onClick={() => remove(s)}>✕</button>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );

  /** One dropped item fills the next empty Quick compare box (or starts a new pair); more open a comparison. */
  const nextBox = () => (a() && !b() ? 1 : 0);
  function dropOnHome(items: DropItem[]) {
    if (items.length > 1) return openDropped(items);
    if (nextBox() === 1) return setB(items[0].path);
    if (a() && b()) setB("");
    setA(items[0].path);
  }

  return (
    <div
      class="home"
      ref={(el) => dropTarget(el, {
        drop: dropOnHome,
        highlight: (items) => [...el.querySelectorAll(items.length > 1 ? ".quick" : `.quick .pathbar[data-side="${nextBox()}"]`)],
      })}
    >
      <div class="home-col">
        <h2>New session</h2>
        <div class="new-grid">
          <For each={NEW_KINDS}>
            {(k) => (
              <button class="new-card" title={k.help} onClick={() => openTab({ kind: k.kind })}>
                <span class="new-icon">{k.icon}</span>
                <span>{KIND_LABEL[k.kind]}</span>
                <span class="muted small">{k.help}</span>
              </button>
            )}
          </For>
        </div>
        <h2>Quick compare</h2>
        <div class="quick">
          <PathBar side={0} dropKind="any" value={a()} onCommit={setA} placeholder="Left file or folder…" />
          <PathBar side={1} dropKind="any" value={b()} onCommit={setB} placeholder="Right file or folder…" />
          <button class="primary" disabled={!a() || !b()} onClick={() => void compare()}>
            Compare
          </button>
          <Show when={qcResult()}>
            <div class="qc-result">
              {qcResult()} <button class="link-btn" onClick={() => void openAuto([a(), b()])}>Open view</button>
            </div>
          </Show>
          <div class="muted small">The viewer is chosen automatically from the file type (folder, text, table, image or binary). Type a path and press Enter, use ‘…’ to browse, or drag files or folders here: one fills the next box, two open the comparison at once.</div>
        </div>
      </div>
      <div class="home-col">
        <h2>Saved sessions</h2>
        {list(saved(), "No saved sessions yet. Use “★ Save Session” in any comparison.")}
        <button class="link-btn session-import" title="Add the sessions from a shared session file" onClick={() => void importSession()}>
          Import session…
        </button>
        <h2>Recent</h2>
        {list(recent(), "Comparisons you open are listed here automatically.")}
      </div>
    </div>
  );
}
