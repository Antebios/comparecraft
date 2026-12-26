import { api, type Session } from "../api";
import { commandsFor, displayKeys, isEnabled, type Command, type MenuRef } from "../commands";
import { isTycho } from "../host";
import { activate, openSession, type Tab } from "../store";
import { Btn } from "./common";
import { showContextMenu } from "./ContextMenu";

/** Opens a menu of `items` below a toolbar button. */
export function dropDown(button: Element, scope: string, items: MenuRef[]) {
  const r = button.getBoundingClientRect();
  showContextMenu(new MouseEvent("contextmenu", { clientX: r.left, clientY: r.bottom }), scope, items);
}

/** Lists the saved sessions of this view's kind; picking one opens it. Other machines' sessions (VS Code) come last. */
export async function sessionsMenu(button: Element, tab: Tab) {
  const list = (await api.listSessions().catch(() => [])).filter((s) => s.saved && s.kind === tab.kind);
  const byName = (a: Session, b: Session) => a.name.localeCompare(b.name);
  const mine = list.filter((s) => !s.savedOn).sort(byName);
  const others = list.filter((s) => s.savedOn).sort((a, b) => a.savedOn!.localeCompare(b.savedOn!) || byName(a, b));
  const item = (s: Session): Command => ({ id: `sess-${s.id}`, menu: "Session", label: s.savedOn ? `${s.name} (${s.savedOn})` : s.name, run: () => openSession(s) });
  const items: MenuRef[] = list.length
    ? [...mine.map(item), ...(mine.length && others.length ? ["-" as const] : []), ...others.map(item)]
    : [{ id: "sess-none", menu: "Session", label: "(No saved sessions)", enabled: () => false, run: () => {} }];
  dropDown(button, tab.id, items);
}

/** The leading Home / Sessions toolbar buttons shared by the file views. */
export function SessionButtons(props: { tab: Tab }) {
  const report = () => commandsFor(props.tab.id).find(c => c.id === "session-report");
  const canReport = () => {
    const command = report();
    return !!command && isEnabled(command, props.tab.id);
  };
  return (
    <>
      <Btn title="Home: show the Home view" kbd={displayKeys("Alt+Home")} onClick={() => activate("home")}>⌂ Home</Btn>
      {isTycho() && <Btn title="CompareCraft report from the files on disk" disabled={!canReport()}
        onClick={() => report()?.run()}>Report…</Btn>}
      <button class="tb-btn" title="Sessions: open a saved session of this type" onClick={(e) => void sessionsMenu(e.currentTarget, props.tab)}>
        ☰ Sessions ▾
      </button>
      <span class="sep" />
    </>
  );
}

/** Primary smart-save action with an adjacent menu for explicit Save As. */
export function SessionSaveButton(props: { tab: Tab; onSave: () => void }) {
  const enabled = () => props.tab.paths.some(Boolean);
  return (
    <div class="session-save-split" role="group" aria-label="Save session">
      <Btn
        title={props.tab.sessionName && !props.tab.locked ? `Save changes to ${props.tab.sessionName}` : "Save this comparison as a named session"}
        kbd={displayKeys("Shift+Ctrl+S")}
        disabled={!enabled()}
        onClick={props.onSave}
      >
        ★ Save Session
      </Btn>
      <button
        class="tb-btn session-save-menu"
        title="More session save options"
        aria-label="More session save options"
        aria-haspopup="menu"
        disabled={!enabled()}
        onClick={(event) => dropDown(event.currentTarget, props.tab.id, ["save-session", "-", "save-session-as"])}
      >
        ▾
      </button>
    </div>
  );
}
