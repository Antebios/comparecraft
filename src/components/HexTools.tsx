import { For, Show } from "solid-js";
import { Modal } from "./common";
import { decodeValues, VALUE_TYPES, type SearchMode } from "../hexData";

export type HexAddrFormat = "hex" | "dec";
export type HexLayout = "side" | "over";
export type HexValuesMode = "off" | "le" | "be";

const MIN_WIDTH = 1;
const MAX_WIDTH = 64;
const WORD = 2;
const DWORD = 4;
const QWORD = 8;
const GROUP_SIZES = [1, WORD, DWORD, QWORD];
const HEX_RADIX = 16;

/** Find (and optionally Replace) bar of Hex Compare: hex bytes or text, Enter = next, Shift+Enter = previous. */
export function HexFindBar(props: {
  query: string;
  onQuery: (q: string) => void;
  /** Replacement text; undefined hides the Replace row. */
  replace?: string;
  onReplace: (q: string) => void;
  mode: SearchMode;
  onMode: (m: SearchMode) => void;
  matchCase: boolean;
  onMatchCase: (v: boolean) => void;
  onFind: (dir: 1 | -1) => void;
  onReplaceOne: () => void;
  onReplaceAll: () => void;
  onClose: () => void;
  status?: string;
  inputRef?: (el: HTMLInputElement) => void;
}) {
  const keys = (enter: (e: KeyboardEvent) => void) => (e: KeyboardEvent) => {
    if (e.key === "Enter") enter(e);
    else if (e.key === "Escape") props.onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const placeholder = () => (props.mode === "hex" ? "DE AD BE EF" : "text");
  return (
    <div class="findbar hfindbar">
      <div class="hfind-row">
        <span class="muted">Find</span>
        <select value={props.mode} onChange={(e) => props.onMode(e.currentTarget.value as SearchMode)} title="Search for hex bytes or for text (UTF-8)">
          <option value="hex">Hex</option>
          <option value="text">Text</option>
        </select>
        <input
          class="find-input"
          value={props.query}
          placeholder={placeholder()}
          spellcheck={false}
          ref={(el) => {
            props.inputRef?.(el);
            setTimeout(() => (el.focus(), el.select()));
          }}
          onInput={(e) => props.onQuery(e.currentTarget.value)}
          onKeyDown={keys((e) => props.onFind(e.shiftKey ? -1 : 1))}
        />
        <button class="tb-btn" title="Find Previous (Shift+F3)" onClick={() => props.onFind(-1)}>▲</button>
        <button class="tb-btn" title="Find Next (F3)" onClick={() => props.onFind(1)}>▼</button>
        <label class="muted" classList={{ disabled: props.mode === "hex" }}>
          <input type="checkbox" checked={props.matchCase} disabled={props.mode === "hex"} onChange={(e) => props.onMatchCase(e.currentTarget.checked)} /> Match case
        </label>
        <Show when={props.status}>
          <span class="muted find-status">{props.status}</span>
        </Show>
        <span class="spacer" />
        <button class="icon-btn" title="Close (Esc)" onClick={props.onClose}>✕</button>
      </div>
      <Show when={props.replace !== undefined}>
        <div class="hfind-row">
          <span class="muted">Replace with</span>
          <input
            class="find-input replace-input"
            value={props.replace ?? ""}
            placeholder={props.mode === "hex" ? "bytes (empty deletes)" : "text (empty deletes)"}
            spellcheck={false}
            onInput={(e) => props.onReplace(e.currentTarget.value)}
            onKeyDown={keys(() => props.onReplaceOne())}
          />
          <button class="tb-btn" title="Replace this match and find the next one" onClick={props.onReplaceOne}>Replace</button>
          <button class="tb-btn" title="Replace every match in the file" onClick={props.onReplaceAll}>Replace All</button>
        </div>
      </Show>
    </div>
  );
}

/** View › Layout…: bytes per line and group, byte addresses, side-by-side or over-under. Changes apply at once. */
export function HexLayoutDialog(props: {
  width: number;
  group: number;
  addr: HexAddrFormat;
  showAddr: boolean;
  layout: HexLayout;
  onChange: (patch: { width?: number; group?: number; addr?: HexAddrFormat; showAddr?: boolean; layout?: HexLayout }) => void;
  onClose: () => void;
}) {
  const setWidth = (v: string) => {
    const n = Math.round(Number(v));
    if (Number.isFinite(n)) props.onChange({ width: Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, n)) });
  };
  return (
    <Modal title="Hex Layout" onClose={props.onClose}>
      <div class="hlayout">
        <label class="opt-row">
          Bytes per line{" "}
          <input type="number" min={MIN_WIDTH} max={MAX_WIDTH} value={props.width} style={{ width: "5em" }} onChange={(e) => setWidth(e.currentTarget.value)} />
        </label>
        <label class="opt-row">
          Bytes per group{" "}
          <select value={props.group} onChange={(e) => props.onChange({ group: +e.currentTarget.value })}>
            <For each={GROUP_SIZES}>{(g) => <option value={g}>{g}</option>}</For>
          </select>
        </label>
        <label class="opt-check">
          <input type="checkbox" checked={props.showAddr} onChange={(e) => props.onChange({ showAddr: e.currentTarget.checked })} /> Show byte addresses
        </label>
        <label class="opt-row">
          Address format{" "}
          <select value={props.addr} disabled={!props.showAddr} onChange={(e) => props.onChange({ addr: e.currentTarget.value as HexAddrFormat })}>
            <option value="hex">Hexadecimal</option>
            <option value="dec">Decimal</option>
          </select>
        </label>
        <fieldset class="opt-group">
          <legend>Panes</legend>
          <label class="opt-check">
            <input type="radio" name="hex-layout" checked={props.layout === "side"} onChange={() => props.onChange({ layout: "side" })} /> Side-by-side
          </label>
          <label class="opt-check">
            <input type="radio" name="hex-layout" checked={props.layout === "over"} onChange={() => props.onChange({ layout: "over" })} /> Over-under
          </label>
        </fieldset>
        <div class="modal-actions">
          <button class="primary" onClick={props.onClose}>Close</button>
        </div>
      </div>
    </Modal>
  );
}

/** Little or big endian values starting at the cursor, for both files. */
export function HexValues(props: {
  little: boolean;
  left: number | null;
  right: number | null;
  byteAt: (side: 0 | 1, off: number) => number | undefined;
  onClose: () => void;
}) {
  const values = (side: 0 | 1, off: number | null) => (off == null ? null : decodeValues((i) => props.byteAt(side, off + i), props.little));
  const left = () => values(0, props.left);
  const right = () => values(1, props.right);
  const at = (off: number | null) => (off == null ? "—" : `0x${off.toString(HEX_RADIX).toUpperCase()}`);
  return (
    <div class="hvalues" aria-label={props.little ? "Little endian values" : "Big endian values"}>
      <table>
        <thead>
          <tr>
            <th>{props.little ? "Little endian" : "Big endian"}</th>
            <th>Left {at(props.left)}</th>
            <th>Right {at(props.right)}</th>
          </tr>
        </thead>
        <tbody>
          <For each={VALUE_TYPES}>
            {(t) => (
              <tr>
                <td class="muted">{t}</td>
                <td>{left()?.[t] ?? "—"}</td>
                <td>{right()?.[t] ?? "—"}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
      <button class="icon-btn" title="Close" onClick={props.onClose}>✕</button>
    </div>
  );
}
