import { ask, isEmbedded, save as saveDialog, writeText } from "../host";
import { batch, createEffect, createMemo, createSignal, For, Index, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import { createStore, unwrap } from "solid-js/store";
import { api, errText, type TableOptions, type TableResult, type TableRow } from "../api";
import { Btn, editorRowHeight, Modal, PathBar, usePaneFocus, useViewport } from "../components/common";
import { displayKeys, registerCommands, type Command, type MenuRef } from "../commands";
import { showContextMenu } from "../components/ContextMenu";
import { externalCommands } from "../components/external";
import FindBar, { searchPattern } from "../components/FindBar";
import { promptText } from "../components/Prompt";
import { dropDown, SessionButtons } from "../components/SessionTools";
import { openTab, persistSession, reportComparison, updateTab, type Tab } from "../store";
import { backupSpec, settings } from "../settings";
import { tableStatus } from "../comparisonStatus";
import { tableInfo } from "../components/InfoDialog";
import { sessionCommands } from "./sessionMenu";
import { dropTarget, sideDrop } from "../fileDrop";

const COL_W = 140;
const MIN_COL_W = 40;
const MAX_COL_W = 480;
/** Approximate pixels per character and cell padding for Resize Columns to Fit. */
const CHAR_PX = 7.5;
const CELL_PAD = 18;
const ROW_NUM_W = 50;
const DEFAULT_SPLIT = 50;
const MIN_SPLIT = 10;
const MAX_SPLIT = 90;
const PERCENT = 100;
/** A revealed row is scrolled to a third of the way down. */
const REVEAL_AT = 3;
const UNDO_LIMIT = 100;
const SIDES = 2;

type Filter = "all" | "diffs" | "same";
type Kind = TableRow["k"];
type Side = 0 | 1;
type SettingsPage = "sheets" | "columns" | "rows" | "type" | "regional";

const DELIMS: readonly (readonly [string, string])[] = [
  ["", "Auto-detect"],
  [",", "Comma"],
  ["\t", "Tab"],
  [";", "Semicolon"],
  ["|", "Pipe"],
  [" ", "Space"],
];
const COLUMN_KINDS: readonly (readonly [string, string])[] = [
  ["", "Default"],
  ["text", "Text"],
  ["number", "Number"],
  ["date", "Date"],
];
const SHEET_DOT: Record<string, string> = { same: "st-same", diff: "st-diff", left: "st-orphan", right: "st-orphan" };

/** Quotes a cell for delimited output when it contains the delimiter, quotes or line breaks. */
// A cell needing quotes: matches "a\"b" and "x\ny"; rejects "plain".
// https://regex101.com/?regex=%5B%22%5Cr%5Cn%5D&testString=a%22b
const NEEDS_QUOTE = /["\r\n]/;
const quote = (c: string, d: string) => (c.includes(d) || NEEDS_QUOTE.test(c) ? `"${c.replaceAll('"', '""')}"` : c);

/** Parses "1, 3 5" (1-based) into sorted zero-based column indices. */
// Separators between numbers: commas and spaces, as in "1, 3 5"; rejects digits.
// https://regex101.com/?regex=%5B%2C%5Cs%5D%2B&flags=g&testString=1%2C%203%205
const LIST_SEP = /[,\s]+/;
const parseCols = (v: string) =>
  [...new Set(v.split(LIST_SEP).map((x) => parseInt(x, 10) - 1).filter((x) => x >= 0))].sort((a, b) => a - b);

/** Compares two cell values for sorting: numbers by value, other text naturally. */
const cellOrder = (a: string, b: string): number => {
  const [x, y] = [Number(a), Number(b)];
  if (a.trim() && b.trim() && Number.isFinite(x) && Number.isFinite(y)) return x - y;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
};

const cloneRows = (rows: readonly (readonly string[])[]): string[][] => rows.map((r) => [...r]);

export default function TableCompare(props: { tab: Tab; active: boolean }) {
  const tab = () => props.tab;
  const left = () => tab().paths[0] ?? "";
  const right = () => tab().paths[1] ?? "";
  const [opts, setOpts] = createStore<TableOptions>({
    delimiter: "",
    header: false,
    keys: [0],
    ignoreCase: false,
    trim: true,
    unimportant: [],
    numTolerance: 0,
    numRelative: false,
    ...((tab().options.table as Partial<TableOptions> | undefined) ?? {}),
  });
  const [result, setResult] = createSignal<TableResult | null>(null);
  const [error, setError] = createSignal("");
  const [message, setMessage] = createSignal("");
  const [filter, setFilter] = createSignal<Filter>((tab().options.tableFilter as Filter) ?? "all");
  const [minor, setMinor] = createSignal((tab().options.ignoreUnimportant as boolean) ?? false);
  const [settingsPage, setSettingsPage] = createSignal<SettingsPage | null>(null);
  const [showDetails, setShowDetails] = createSignal((tab().options.tableDetails as boolean) ?? true);
  const [showRowNums, setShowRowNums] = createSignal((tab().options.tableRowNums as boolean) ?? true);
  const [hideSameCols, setHideSameCols] = createSignal((tab().options.hideSameColumns as boolean) ?? false);
  const [colW, setColW] = createSignal<number[]>([]);
  const [sel, setSel] = createSignal(-1);
  const [anchor, setAnchor] = createSignal(-1);
  /** Selected display column, or -1 for the whole row. */
  const [selCol, setSelCol] = createSignal(-1);
  const [selSide, setSelSide] = createSignal<Side>(0);
  const paneFocus = usePaneFocus<Side>(0, setSelSide);
  const [split, setSplit] = createSignal((tab().options.tableSplit as number) ?? DEFAULT_SPLIT);
  /** Each side's rows as read (header row included), edited in place of the files until saved. */
  const [raw, setRaw] = createSignal<[string[][], string[][]] | null>(null);
  const [dirty, setDirty] = createSignal<[boolean, boolean]>([false, false]);
  const [editing, setEditing] = createSignal<{ ri: number; c: number; side: Side } | null>(null);
  const [findOpen, setFindOpen] = createSignal(false);
  const [replaceOpen, setReplaceOpen] = createSignal(false);
  const [findQuery, setFindQuery] = createSignal("");
  const [findCase, setFindCase] = createSignal(false);
  const [findRegex, setFindRegex] = createSignal(false);
  const [replaceText, setReplaceText] = createSignal("");
  const undoStack: [string[][], string[][], [boolean, boolean]][] = [];
  const redoStack: [string[][], string[][], [boolean, boolean]][] = [];

  createEffect(
    on([filter, minor, showDetails, showRowNums, split, hideSameCols], ([f, m, d, n, sp, h]) =>
      updateTab(tab().id, { options: { ...tab().options, tableFilter: f, ignoreUnimportant: m, tableDetails: d, tableRowNums: n, tableSplit: sp, hideSameColumns: h } }),
      { defer: true },
    ),
  );
  createEffect(() => updateTab(tab().id, { dirty: dirty()[0] || dirty()[1] }));

  let scroller!: HTMLDivElement;
  let rightPane!: HTMLDivElement;
  let panes!: HTMLDivElement;
  const vp = useViewport(() => scroller);

  /** Each side scrolls horizontally on its own; vertical scrolling stays in step. */
  function onPaneScroll(from: HTMLDivElement, to: HTMLDivElement) {
    if (to.scrollTop !== from.scrollTop) to.scrollTop = from.scrollTop;
    vp.setScrollTop(from.scrollTop);
  }

  function startSplit(e: PointerEvent) {
    const bar = e.currentTarget as HTMLElement;
    bar.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const r = panes.getBoundingClientRect();
      if (r.width > 0) setSplit(Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, ((ev.clientX - r.left) / r.width) * PERCENT)));
    };
    const up = () => {
      bar.removeEventListener("pointermove", move);
      bar.removeEventListener("pointerup", up);
    };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", up);
  }

  const plainOpts = (): TableOptions => JSON.parse(JSON.stringify(unwrap(opts))) as TableOptions;
  const anyDirty = () => dirty()[0] || dirty()[1];

  let comparisonSeq = 0;
  onCleanup(() => { comparisonSeq++; });
  /** Compares the files (or, with unsaved edits, the edited rows). */
  async function refresh(fromFiles = true) {
    const seq = ++comparisonSeq;
    if (!left() || !right()) return;
    const paths = [...tab().paths];
    setError("");
    try {
      const data = raw();
      const r = !fromFiles && data ? await api.compareTableData(data[0], data[1], plainOpts()) : await api.compareTables(paths[0], paths[1], plainOpts());
      if (seq !== comparisonSeq) return;
      batch(() => {
        // An in-memory comparison keeps the sheet list and editability of the files.
        const prev = result();
        setResult(!fromFiles && prev ? { ...r, sheets: prev.sheets, sheet: prev.sheet, delimiter: prev.delimiter, editable: prev.editable } : r);
        if (fromFiles) {
          setRaw([cloneRows(r.leftRaw), cloneRows(r.rightRaw)]);
          setDirty([false, false]);
        }
        if (hideSameCols() || colW().length !== r.columns) setColW([]);
      });
      if (fromFiles) reportComparison(tab(), paths, tableStatus(r));
    } catch (e) {
      if (seq !== comparisonSeq) return;
      setError(errText(e));
      setResult(null);
      reportComparison(tab(), paths, { status: "error", error: errText(e) });
    }
  }

  onMount(async () => {
    await refresh();
    if (left() && right()) void persistSession(tab());
  });

  async function confirmDiscard(): Promise<boolean> {
    return !anyDirty() || ask("Discard the unsaved changes to the tables?", { kind: "warning" });
  }

  async function setPath(i: Side, p: string) {
    await setPaths(i === 0 ? [p] : [undefined, p]);
  }
  /** Replaces the given sides (left, right) at once. */
  async function setPaths(next: (string | undefined)[]) {
    if (!(await confirmDiscard())) return;
    const paths = [...tab().paths];
    next.forEach((p, i) => p !== undefined && (paths[i] = p));
    updateTab(tab().id, { paths });
    setOpts("sheet", 0);
    await refresh();
    void persistSession(tab());
  }

  /** Stores the options and recompares; read options (format, sheets) need the files read again. */
  function apply(reread = true) {
    updateTab(tab().id, { options: { ...tab().options, table: plainOpts() } });
    if (reread && anyDirty()) {
      setMessage("Save or reload the edited tables to read them with these settings; comparing the edited rows.");
      return void refresh(false);
    }
    void refresh(reread);
  }

  async function reload() {
    if (!(await confirmDiscard())) return;
    await refresh();
  }

  async function swap() {
    if (!(await confirmDiscard())) return;
    batch(() => {
      updateTab(tab().id, { paths: [right(), left()], titles: [tab().titles?.[1] ?? null, tab().titles?.[0] ?? null] });
      const next: Side = selSide() === 0 ? 1 : 0;
      paneFocus.focus(next, next === 0 ? scroller : rightPane);
      setSelSide(next);
    });
    await refresh();
  }

  /** Row kind after "Ignore Unimportant Differences" is applied. */
  const kindOf = (r: TableRow): Kind => (r.k === "unimportant" && minor() ? "same" : r.k);

  const rows = createMemo(() => {
    const r = result();
    if (!r) return [];
    const idx = r.rows.map((_, i) => i);
    const f = filter();
    if (f === "all") return idx;
    return idx.filter((i) => (kindOf(r.rows[i]) === "same") === (f === "same"));
  });

  const diffRowIdx = createMemo(() => rows().filter((i) => kindOf(result()!.rows[i]) !== "same"));

  /** Display columns, without the ones that never differ when Hide Same Columns is on. */
  const cols = createMemo(() => {
    const r = result();
    const all = Array.from({ length: r?.columns ?? 0 }, (_, i) => i);
    if (!hideSameCols() || !r) return all;
    const differs = new Set(r.rows.flatMap((row) => (minor() ? (row.cells ?? []).filter((c) => !row.minor?.includes(c)) : row.cells ?? [])));
    return all.filter((c) => differs.has(c) || opts.keys.includes(c));
  });
  const widthOf = (c: number) => colW()[c] ?? COL_W;

  function reveal(ri: number) {
    const vis = rows().indexOf(ri);
    if (vis < 0) return;
    const top = vis * editorRowHeight();
    if (top < scroller.scrollTop || top + editorRowHeight() > scroller.scrollTop + vp.height() - editorRowHeight()) scroller.scrollTop = Math.max(0, top - vp.height() / REVEAL_AT);
  }
  function revealCol(c: number) {
    const at = cols().indexOf(c);
    if (at < 0) return;
    const x = (showRowNums() ? ROW_NUM_W : 0) + cols().slice(0, at).reduce((n, k) => n + widthOf(k), 0);
    const pane = selSide() === 0 ? scroller : rightPane;
    if (x < pane.scrollLeft || x + widthOf(c) > pane.scrollLeft + pane.clientWidth) pane.scrollLeft = Math.max(0, x - pane.clientWidth / REVEAL_AT);
  }

  function select(ri: number, extend = false, col = selCol()) {
    batch(() => {
      if (!extend || anchor() < 0) setAnchor(ri);
      setSel(ri);
      setSelCol(col);
    });
    reveal(ri);
    if (col >= 0) revealCol(col);
  }

  function nav(dir: 1 | -1) {
    const list = diffRowIdx();
    const cur = sel();
    const next = dir > 0 ? list.find((i) => i > cur) : [...list].reverse().find((i) => i < cur);
    if (next === undefined) return setMessage(dir > 0 ? "No more differences below." : "No more differences above.");
    setMessage("");
    select(next, false, -1);
  }

  /** Differing cells in display order: [row index, display column]. */
  const diffCells = createMemo(() => {
    const r = result();
    if (!r) return [] as [number, number][];
    const shown = new Set(cols());
    return rows().flatMap((ri) => {
      const row = r.rows[ri];
      const cells = (row.cells ?? []).filter((c) => shown.has(c) && !(minor() && row.minor?.includes(c)));
      return cells.sort((a, b) => cols().indexOf(a) - cols().indexOf(b)).map((c): [number, number] => [ri, c]);
    });
  });
  function navCell(dir: 1 | -1) {
    const list = diffCells();
    const pos = (ri: number, c: number) => rows().indexOf(ri) * (cols().length + 1) + cols().indexOf(c);
    const here = pos(sel(), Math.max(selCol(), dir > 0 ? -1 : 0));
    const next = dir > 0 ? list.find(([ri, c]) => pos(ri, c) > here) : [...list].reverse().find(([ri, c]) => pos(ri, c) < here);
    if (!next) return setMessage(dir > 0 ? "No more different cells below." : "No more different cells above.");
    setMessage("");
    select(next[0], false, next[1]);
  }

  /** Sheets that differ, for Next/Previous Difference Sheet. */
  function navSheet(dir: 1 | -1) {
    const r = result();
    if (!r) return;
    const order = r.sheets.map((_, i) => i);
    const candidates = dir > 0 ? order.filter((i) => i > r.sheet) : order.filter((i) => i < r.sheet).reverse();
    const next = candidates.find((i) => r.sheets[i].status !== "same");
    if (next === undefined) return setMessage("No more different sheets.");
    void showSheet(next);
  }
  async function showSheet(i: number) {
    if (!(await confirmDiscard())) return;
    setOpts("sheet", i);
    apply(true);
  }

  function move(dir: 1 | -1, extend = false) {
    const list = rows();
    if (!list.length) return;
    const at = list.indexOf(sel());
    const next = list[Math.min(list.length - 1, Math.max(0, at < 0 ? 0 : at + dir))];
    select(next, extend);
  }
  function moveCol(dir: 1 | -1) {
    const list = cols();
    if (!list.length) return;
    const at = list.indexOf(selCol());
    select(Math.max(sel(), rows()[0] ?? 0), false, list[Math.min(list.length - 1, Math.max(0, at < 0 ? 0 : at + dir))]);
  }

  /** Visible rows between the anchor and the selection, in display order. */
  const selected = createMemo(() => {
    const list = rows();
    const a = list.indexOf(anchor()),
      b = list.indexOf(sel());
    if (b < 0) return [];
    if (a < 0) return [sel()];
    return list.slice(Math.min(a, b), Math.max(a, b) + 1);
  });

  function selectAll() {
    const list = rows();
    if (!list.length) return;
    batch(() => {
      setAnchor(list[0]);
      setSel(list[list.length - 1]);
    });
  }

  const sideRows = (s: Side) => (s === 0 ? result()!.left : result()!.right);
  const lineOf = (s: Side, ri: number): number | undefined => {
    const row = result()?.rows[ri];
    if (!row) return undefined;
    return s === 0 ? row.l : row.r;
  };

  async function copy() {
    const r = result();
    if (!r || !selected().length) return;
    const s = selSide();
    const d = r.delimiter;
    const single = selected().length === 1 && selCol() >= 0;
    const lines = selected()
      .map((ri) => {
        const n = lineOf(s, ri);
        if (n === undefined) return null;
        const cells = sideRows(s)[n];
        return single ? cells[selCol()] ?? "" : cells.map((c) => quote(c, d)).join(d);
      })
      .filter((x): x is string => x !== null);
    if (!lines.length) return;
    try {
      await writeText(lines.join("\n"));
    } catch {
      await navigator.clipboard.writeText(lines.join("\n")).catch((e) => setMessage(`Clipboard unavailable: ${errText(e)}`));
    }
  }

  const toggleCol = (field: "keys" | "unimportant", c: number) => {
    setOpts(field, opts[field].includes(c) ? opts[field].filter((k) => k !== c) : [...opts[field], c].sort((a, b) => a - b));
    apply(false);
  };

  // ---- Editing -------------------------------------------------------------------------------

  /** Delimited text sides of the desktop app can be edited and saved (the VS Code host is view-only). */
  const editable = (s: Side) => !isEmbedded() && !!result()?.editable[s] && !tab().readOnly?.[s];
  /** Raw row index of display line `n` on a side (the header row comes first when there is one). */
  const rawRow = (n: number) => n + (opts.header ? 1 : 0);
  const origCol = (s: Side, c: number) => (s === 0 ? result()?.leftCols[c] : result()?.rightCols[c]) ?? null;

  /** Applies an edit to the raw rows of side `s` and recompares the edited tables. */
  function edit(s: Side, change: (rows: string[][]) => string[][] | null, note = "") {
    const data = raw();
    if (!data) return;
    if (!editable(s)) return setMessage("This side can't be edited (only delimited text files can be saved).");
    const next = change(cloneRows(data[s]));
    if (!next) return;
    undoStack.push([data[0], data[1], dirty()]);
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    redoStack.length = 0;
    batch(() => {
      setRaw(s === 0 ? [next, data[1]] : [data[0], next]);
      setDirty(s === 0 ? [true, dirty()[1]] : [dirty()[0], true]);
    });
    if (note) setMessage(note);
    void refresh(false);
  }
  function restore(from: typeof undoStack, to: typeof undoStack) {
    const data = raw();
    const prev = from.pop();
    if (!prev || !data) return;
    to.push([data[0], data[1], dirty()]);
    batch(() => {
      setRaw([prev[0], prev[1]]);
      setDirty(prev[2]);
    });
    void refresh(false);
  }

  /** Modify Cell: sets a cell's text. */
  function setCell(s: Side, ri: number, c: number, value: string) {
    const n = lineOf(s, ri);
    const oc = origCol(s, c);
    if (n === undefined) return setMessage("There is no row on this side; insert one first.");
    if (oc === null) return setMessage("This side has no such column; insert one first.");
    edit(s, (rs) => {
      const row = rs[rawRow(n)] ?? [];
      if ((row[oc] ?? "") === value) return null;
      const filled = [...row, ...new Array<string>(Math.max(0, oc + 1 - row.length)).fill("")];
      filled[oc] = value;
      return rs.map((r, i) => (i === rawRow(n) ? filled : r));
    });
  }

  /** Line index where a row inserted at display row `ri` goes on side `s`. */
  function insertionPoint(s: Side, ri: number): number {
    const r = result();
    const after = r?.rows.slice(ri).map((row) => (s === 0 ? row.l : row.r)).find((v) => v !== undefined);
    return after ?? sideRows(s).length;
  }
  function insertRow(s: Side, below: boolean) {
    const ri = sel();
    const n = lineOf(s, ri);
    const at = n === undefined ? insertionPoint(s, Math.max(0, ri)) : n + (below ? 1 : 0);
    const width = result()?.columns ?? 1;
    edit(s, (rs) => [...rs.slice(0, rawRow(at)), new Array<string>(width).fill(""), ...rs.slice(rawRow(at))], "Inserted a row.");
  }
  function deleteRows(s: Side) {
    const lines = new Set(selected().map((ri) => lineOf(s, ri)).filter((n): n is number => n !== undefined).map(rawRow));
    if (!lines.size) return;
    edit(s, (rs) => rs.filter((_, i) => !lines.has(i)), `Deleted ${lines.size} row(s).`);
  }
  function insertColumn(s: Side) {
    const oc = selCol() >= 0 ? origCol(s, selCol()) : null;
    const at = oc === null ? Math.max(...(raw()?.[s] ?? [[]]).map((r) => r.length), 0) : oc + 1;
    edit(s, (rs) => rs.map((r) => [...r.slice(0, at), ...new Array<string>(Math.max(0, at - r.length)).fill(""), "", ...r.slice(at)]), "Inserted a column.");
  }
  function deleteColumn(s: Side) {
    const oc = selCol() >= 0 ? origCol(s, selCol()) : null;
    if (oc === null) return setMessage("Select a cell in the column to delete.");
    edit(s, (rs) => rs.map((r) => r.filter((_, i) => i !== oc)), "Deleted a column.");
  }
  /** Copy Cell / Copy Row to the other side. */
  function copyToOther(from: Side, wholeRow: boolean) {
    const to: Side = from === 0 ? 1 : 0;
    const ri = sel();
    const n = lineOf(from, ri);
    if (n === undefined) return setMessage("Select a row that exists on this side.");
    const src = sideRows(from)[n];
    if (!wholeRow) {
      if (selCol() < 0) return setMessage("Select a cell first.");
      return setCell(to, ri, selCol(), src[selCol()] ?? "");
    }
    const target = lineOf(to, ri);
    const width = Math.max(...cols().map((c) => (origCol(to, c) ?? -1) + 1), 0);
    const mapped = Array.from({ length: width }, (_, oc) => {
      const c = (to === 0 ? result()!.leftCols : result()!.rightCols).indexOf(oc);
      return c >= 0 ? src[c] ?? "" : "";
    });
    edit(to, (rs) => {
      if (target !== undefined) return rs.map((r, i) => (i === rawRow(target) ? mapped : r));
      const at = rawRow(insertionPoint(to, ri));
      return [...rs.slice(0, at), mapped, ...rs.slice(at)];
    }, `Copied the row to the ${to === 0 ? "left" : "right"}.`);
  }
  /** Sort: orders a side's rows by the selected column. */
  function sortSide(s: Side, desc: boolean) {
    const oc = selCol() >= 0 ? origCol(s, selCol()) : null;
    if (oc === null) return setMessage("Select a cell in the column to sort by.");
    const head = opts.header ? 1 : 0;
    edit(s, (rs) => [...rs.slice(0, head), ...rs.slice(head).sort((a, b) => (desc ? -1 : 1) * cellOrder(a[oc] ?? "", b[oc] ?? ""))], "Sorted the rows.");
  }

  async function saveSide(s: Side, as = false): Promise<boolean> {
    const data = raw();
    const r = result();
    if (!data || !r) return false;
    let path = tab().paths[s] ?? "";
    if (as || !path) {
      const picked = await saveDialog({ defaultPath: path || undefined });
      if (!picked) return false;
      path = picked;
    }
    try {
      await api.saveTable(path, data[s], r.delimiter, opts.quote ?? '"', backupSpec(settings.backupOnSave && !tab().noBackups));
      setDirty(s === 0 ? [false, dirty()[1]] : [dirty()[0], false]);
      if (path !== tab().paths[s]) {
        const paths = [...tab().paths];
        paths[s] = path;
        updateTab(tab().id, { paths });
      }
      setMessage(`Saved ${path}`);
      return true;
    } catch (e) {
      setMessage(`Save failed: ${errText(e)}`);
      return false;
    }
  }
  async function saveAll() {
    if (dirty()[0]) await saveSide(0);
    if (dirty()[1]) await saveSide(1);
  }

  // ---- Find, go to, columns -------------------------------------------------------------------

  function find(dir: 1 | -1) {
    const pat = searchPattern(findQuery(), findCase(), findRegex());
    if (typeof pat === "string") return setMessage(pat);
    if (!findQuery() || !result()) return setFindOpen(true);
    const order = rows().flatMap((ri) => ([0, 1] as Side[]).flatMap((s) => cols().map((c) => [ri, s, c] as const)));
    if (!order.length) return;
    const here = order.findIndex(([ri, s, c]) => ri === sel() && s === selSide() && c === selCol());
    const n = order.length;
    const k = Array.from({ length: n }, (_, i) => i + 1).find((step) => {
      const [ri, s, c] = order[(((here + dir * step) % n) + n) % n];
      const line = lineOf(s, ri);
      pat.lastIndex = 0;
      return line !== undefined && pat.test(sideRows(s)[line][c] ?? "");
    });
    if (k === undefined) return setMessage(`“${findQuery()}” not found.`);
    const [ri, s, c] = order[(((here + dir * k) % n) + n) % n];
    setMessage("");
    setSelSide(s);
    select(ri, false, c);
  }
  const replaceWith = () => (findRegex() ? replaceText() : replaceText().replaceAll("$", "$$$$"));
  function replaceCurrent() {
    const pat = searchPattern(findQuery(), findCase(), findRegex());
    if (typeof pat === "string" || !findQuery()) return;
    const s = selSide();
    const n = lineOf(s, sel());
    const value = n !== undefined && selCol() >= 0 ? sideRows(s)[n][selCol()] ?? "" : null;
    if (value !== null && editable(s) && value.replace(pat, replaceWith()) !== value) setCell(s, sel(), selCol(), value.replace(pat, replaceWith()));
    find(1);
  }
  function replaceAll() {
    const pat = searchPattern(findQuery(), findCase(), findRegex());
    if (typeof pat === "string" || !findQuery()) return;
    const s = selSide();
    const count = (raw()?.[s] ?? []).reduce((acc, r) => acc + r.reduce((m, c) => m + (c.match(pat)?.length ?? 0), 0), 0);
    if (!count) return setMessage(`“${findQuery()}” not found on the ${s === 0 ? "left" : "right"} side.`);
    edit(s, (rs) => rs.map((r) => r.map((c) => c.replace(pat, replaceWith()))), `Replaced ${count} match(es).`);
  }

  async function goTo() {
    const v = await promptText("Go To", `Row (and optionally column) on the ${selSide() === 0 ? "left" : "right"} side, e.g. 12 or 12, 3:`);
    const [rowN, colN] = (v ?? "").split(LIST_SEP).map((x) => parseInt(x, 10));
    if (!Number.isFinite(rowN)) return;
    const s = selSide();
    const ri = result()?.rows.findIndex((r) => (s === 0 ? r.l : r.r) === rowN - 1) ?? -1;
    if (ri < 0) return setMessage(`Row ${rowN} does not exist.`);
    if (!rows().includes(ri)) setFilter("all");
    select(ri, false, Number.isFinite(colN) ? Math.max(0, Math.min((result()?.columns ?? 1) - 1, colN - 1)) : selCol());
  }

  /** Resize Columns to Fit: each column as wide as its longest value (within limits). */
  function fitColumns() {
    const r = result();
    if (!r) return;
    const longest = (c: number) => Math.max(colName(c).length, ...r.left.map((row) => (row[c] ?? "").length), ...r.right.map((row) => (row[c] ?? "").length));
    setColW(Array.from({ length: r.columns }, (_, c) => Math.max(MIN_COL_W, Math.min(MAX_COL_W, Math.round(longest(c) * CHAR_PX + CELL_PAD)))));
  }

  const formatItems = (): MenuRef[] => [
    ...DELIMS.map(([d, label]): Command => ({
      id: `fmt-${label}`, menu: "Session", label, checked: () => opts.delimiter === d && !opts.fixedWidths?.length, run: () => (setOpts("delimiter", d), setOpts("fixedWidths", []), apply()),
    })),
    "-",
    { id: "fmt-header", menu: "Session", label: "First Line Contains Column Names", checked: () => opts.header, run: () => (setOpts("header", !opts.header), apply()) },
    { id: "fmt-type", menu: "Session", label: "Type…", run: () => setSettingsPage("type") },
    { id: "fmt-regional", menu: "Session", label: "Regional…", run: () => setSettingsPage("regional") },
  ];

  const filterCmd = (f: Filter, label: string): Command => ({
    id: `show-${f}`, menu: "View", group: "filter", label, checked: () => filter() === f, run: () => setFilter(f),
  });
  const s0 = () => selSide();
  const hasCell = () => sel() >= 0 && selCol() >= 0;
  registerCommands(tab().id, [
    ...sessionCommands({
      tab,
      title: "Table Compare",
      dirty: anyDirty,
      notify: setMessage,
      report: {
        kind: "table",
        enabled: () => !!result(),
        request: () => ({ type: "pair", kind: "table", left: left(), right: right(), view: { table: plainOpts() } }),
      },
      info: { enabled: () => !!result(), lines: () => tableInfo(result()!) },
    }),
    { id: "settings", menu: "Session", group: "session", label: "Session Settings…", checked: () => settingsPage() !== null, run: () => setSettingsPage(settingsPage() ? null : "columns") },
    { id: "swap", menu: "Session", group: "files", label: "Swap Sides", run: () => void swap() },
    { id: "reload", menu: "Session", group: "files", label: "Reload", keys: "F5", run: () => void reload() },
    { id: "compare-using", menu: "Session", group: "using", label: "Compare Files Using", submenu: () => ["as-text", "as-hex"], run: () => {} },
    { id: "as-text", menu: "Session", hidden: true, label: "Text Compare", enabled: () => !!left() && !!right(), run: () => openTab({ kind: "text", paths: [left(), right()] }) },
    { id: "as-hex", menu: "Session", hidden: true, label: "Hex Compare", enabled: () => !!left() && !!right(), run: () => openTab({ kind: "hex", paths: [left(), right()] }) },
    { id: "save", menu: "File", group: "save", label: "Save", keys: "Ctrl+S", enabled: anyDirty, run: () => void saveAll() },
    { id: "save-left", menu: "File", group: "save", label: "Save Left", enabled: () => dirty()[0], run: () => void saveSide(0) },
    { id: "save-right", menu: "File", group: "save", label: "Save Right", enabled: () => dirty()[1], run: () => void saveSide(1) },
    { id: "save-as", menu: "File", group: "save", label: "Save As…", keys: "F12", enabled: () => editable(s0()), run: () => void saveSide(s0(), true) },
    { id: "undo", menu: "Edit", group: "undo", label: "Undo", keys: "Ctrl+Z", enabled: () => undoStack.length > 0 || anyDirty(), run: () => restore(undoStack, redoStack) },
    { id: "redo", menu: "Edit", group: "undo", label: "Redo", keys: "Ctrl+Y", altKeys: ["Shift+Ctrl+Z"], run: () => restore(redoStack, undoStack) },
    { id: "copy", menu: "Edit", group: "clip", label: "Copy", keys: "Ctrl+C", altKeys: ["Ctrl+Insert"], enabled: () => selected().length > 0, run: copy },
    { id: "select-all", menu: "Edit", group: "clip", label: "Select All", keys: "Ctrl+A", enabled: () => rows().length > 0, run: selectAll },
    { id: "modify-cell", menu: "Edit", group: "cell", label: "Modify Cell", keys: "F2", enabled: () => hasCell() && editable(s0()), run: () => setEditing({ ri: sel(), c: selCol(), side: s0() }) },
    { id: "copy-cell-other", menu: "Edit", group: "cell", label: "Copy Cell to Other Side", keys: "Ctrl+R", enabled: () => hasCell(), run: () => copyToOther(s0(), false) },
    { id: "copy-row-other", menu: "Edit", group: "cell", label: "Copy Row to Other Side", keys: "Shift+Ctrl+R", enabled: () => sel() >= 0, run: () => copyToOther(s0(), true) },
    { id: "insert-row", menu: "Edit", group: "rows", label: "Insert Row", keys: "Ctrl+Enter", enabled: () => editable(s0()), run: () => insertRow(s0(), true) },
    { id: "insert-row-above", menu: "Edit", group: "rows", label: "Insert Row Above", keys: "Shift+Ctrl+Enter", enabled: () => editable(s0()), run: () => insertRow(s0(), false) },
    { id: "delete-row", menu: "Edit", group: "rows", label: "Delete Row", keys: "Del", enabled: () => sel() >= 0 && editable(s0()) && !editing(), run: () => deleteRows(s0()) },
    { id: "insert-col", menu: "Edit", group: "cols", label: "Insert Column", enabled: () => editable(s0()), run: () => insertColumn(s0()) },
    { id: "delete-col", menu: "Edit", group: "cols", label: "Delete Column", enabled: () => hasCell() && editable(s0()), run: () => deleteColumn(s0()) },
    { id: "sort-asc", menu: "Edit", group: "sort", label: "Sort Ascending", enabled: () => hasCell() && editable(s0()), run: () => sortSide(s0(), false) },
    { id: "sort-desc", menu: "Edit", group: "sort", label: "Sort Descending", enabled: () => hasCell() && editable(s0()), run: () => sortSide(s0(), true) },
    { id: "next-diff", menu: "Search", group: "diff", label: "Next Difference", keys: "Ctrl+N", altKeys: ["Alt+Down"], run: () => nav(1) },
    { id: "prev-diff", menu: "Search", group: "diff", label: "Previous Difference", keys: "Ctrl+P", altKeys: ["Alt+Up"], run: () => nav(-1) },
    { id: "next-diff-cell", menu: "Search", group: "diff", label: "Next Difference Cell", keys: "Alt+Right", run: () => navCell(1) },
    { id: "prev-diff-cell", menu: "Search", group: "diff", label: "Previous Difference Cell", keys: "Alt+Left", run: () => navCell(-1) },
    { id: "next-diff-sheet", menu: "Search", group: "sheet", label: "Next Difference Sheet", keys: "Ctrl+PgDn", enabled: () => (result()?.sheets.length ?? 0) > 1, run: () => navSheet(1) },
    { id: "prev-diff-sheet", menu: "Search", group: "sheet", label: "Previous Difference Sheet", keys: "Ctrl+PgUp", enabled: () => (result()?.sheets.length ?? 0) > 1, run: () => navSheet(-1) },
    { id: "find", menu: "Search", group: "find", label: "Find…", keys: "Ctrl+F", inInputs: true, run: () => setFindOpen(true) },
    { id: "replace", menu: "Search", group: "find", label: "Replace…", keys: "Ctrl+H", inInputs: true, run: () => (setFindOpen(true), setReplaceOpen(true)) },
    { id: "find-next", menu: "Search", group: "find", label: "Find Next", keys: "F3", run: () => find(1) },
    { id: "find-prev", menu: "Search", group: "find", label: "Find Previous", keys: "Shift+F3", run: () => find(-1) },
    { id: "goto", menu: "Search", group: "find", label: "Go To…", keys: "Ctrl+G", run: () => void goTo() },
    { id: "row-up", menu: "Search", hidden: true, label: "Row Up", keys: "Up", run: () => move(-1) },
    { id: "row-down", menu: "Search", hidden: true, label: "Row Down", keys: "Down", run: () => move(1) },
    { id: "col-left", menu: "Search", hidden: true, label: "Column Left", keys: "Left", run: () => moveCol(-1) },
    { id: "col-right", menu: "Search", hidden: true, label: "Column Right", keys: "Right", run: () => moveCol(1) },
    { id: "sel-up", menu: "Search", hidden: true, label: "Extend Selection Up", keys: "Shift+Up", run: () => move(-1, true) },
    { id: "sel-down", menu: "Search", hidden: true, label: "Extend Selection Down", keys: "Shift+Down", run: () => move(1, true) },
    filterCmd("all", "Show All"),
    filterCmd("diffs", "Show Differences"),
    filterCmd("same", "Show Same"),
    { id: "ignore-unimp", menu: "View", group: "rules", label: "Ignore Unimportant Differences", checked: minor, run: () => setMinor(!minor()) },
    { id: "hide-same-cols", menu: "View", group: "cols", label: "Hide Same Columns", checked: hideSameCols, run: () => setHideSameCols(!hideSameCols()) },
    { id: "fit-cols", menu: "View", group: "cols", label: "Resize Columns to Fit", run: fitColumns },
    { id: "row-nums", menu: "View", group: "show", label: "Row Numbers", checked: showRowNums, run: () => setShowRowNums(!showRowNums()) },
    { id: "details", menu: "View", group: "show", label: "Details", checked: showDetails, run: () => setShowDetails(!showDetails()) },
    ...externalCommands(() => tab().paths[selSide()] || undefined),
  ]);
  const onContext = (e: MouseEvent) => {
    showContextMenu(e, tab().id, [
      "modify-cell", "copy-cell-other", "copy-row-other", "-", "insert-row", "delete-row", "insert-col", "delete-col", "-",
      "copy", "select-all", "-", "next-diff", "prev-diff", "next-diff-cell", "prev-diff-cell", "-", "show-all", "show-diffs", "show-same", "ignore-unimp", "-", "reload", "swap", "-", "open-default", "reveal",
    ]);
  };
  const onHeaderContext = (e: MouseEvent, c: number) => {
    e.stopPropagation();
    showContextMenu(e, tab().id, [
      { id: "col-key", menu: "Edit", label: "Key Column", checked: () => opts.keys.includes(c), run: () => toggleCol("keys", c) },
      { id: "col-unimp", menu: "Edit", label: "Unimportant Column", checked: () => opts.unimportant.includes(c), enabled: () => !opts.keys.includes(c), run: () => toggleCol("unimportant", c) },
      ...COLUMN_KINDS.map(([k, label]): Command => ({
        id: `col-kind-${k || "default"}`, menu: "Edit", label: `Compare as ${label}`, checked: () => (opts.columnKinds?.[c] ?? "") === k,
        run: () => {
          const kinds = [...(opts.columnKinds ?? [])];
          kinds[c] = k;
          setOpts("columnKinds", kinds);
          apply(false);
        },
      })),
    ]);
  };

  const win = createMemo(() => {
    const list = rows();
    const { start, end } = vp.range(list.length);
    return Array.from({ length: Math.max(0, end - start) }, (_, k) => ({ i: start + k, ri: list[start + k] }));
  });

  const colName = (c: number) => result()?.header[c] || `Col ${c + 1}`;
  const lnW = () => (showRowNums() ? ROW_NUM_W : 0);
  const gridWidth = () => cols().reduce((n, c) => n + widthOf(c), 0) + lnW();
  const selSet = createMemo(() => new Set(selected()));

  const cellClass = (r: TableRow | undefined, c: number, filler: boolean) => {
    const changed = !!r?.cells?.includes(c);
    const unimp = changed && !!r?.minor?.includes(c);
    return { tchanged: changed && !unimp, tminor: unimp, tkey: opts.keys.includes(c), tunimpcol: opts.unimportant.includes(c), filler };
  };

  const side = (s: Side, ri: number) => {
    const r = () => result()!.rows[ri];
    const n = () => (s === 0 ? r().l : r().r);
    const cells = () => (n() !== undefined ? sideRows(s)[n()!] : undefined);
    return (
      <div
        class="tside"
        classList={{ selside: selSide() === s && selSet().has(ri), "kb-target": selSide() === s && sel() === ri }}
        style={{ width: `${gridWidth()}px` }}
        onMouseDown={(e) => {
          if (e.button !== 0 && selSet().has(ri) && selSide() === s) return;
          setSelSide(s);
          const cellEl = (e.target as HTMLElement).closest<HTMLElement>("[data-col]");
          select(ri, e.shiftKey, cellEl ? Number(cellEl.dataset.col) : -1);
        }}
        onDblClick={(e) => {
          const cellEl = (e.target as HTMLElement).closest<HTMLElement>("[data-col]");
          if (cellEl && editable(s)) setEditing({ ri, c: Number(cellEl.dataset.col), side: s });
        }}
      >
        <Show when={showRowNums()}>
          <span class="tln">{n() !== undefined ? n()! + 1 : ""}</span>
        </Show>
        <For each={cols()}>
          {(c) => (
            <span
              class="tcell"
              data-col={c}
              classList={{ ...cellClass(r(), c, !cells()), "cell-sel": selSide() === s && sel() === ri && selCol() === c }}
              style={{ width: `${widthOf(c)}px` }}
              title={cells()?.[c] ?? ""}
            >
              <Show when={editing()?.ri === ri && editing()?.c === c && editing()?.side === s} fallback={cells()?.[c] ?? ""}>
                <input
                  class="cell-edit"
                  value={cells()?.[c] ?? ""}
                  ref={(el) => queueMicrotask(() => (el.focus(), el.select()))}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") (setEditing(null), setCell(s, ri, c, e.currentTarget.value));
                    if (e.key === "Escape") setEditing(null);
                  }}
                  onBlur={(e) => editing() && (setEditing(null), setCell(s, ri, c, e.currentTarget.value))}
                />
              </Show>
            </span>
          )}
        </For>
      </div>
    );
  };

  const counts = () => {
    const r = result();
    const c: Record<Kind, number> = { same: 0, changed: 0, unimportant: 0, left: 0, right: 0 };
    r?.rows.forEach((x) => c[x.k]++);
    return c;
  };

  const headerSide = () => (
    <div class="tside" style={{ width: `${gridWidth()}px` }}>
      <Show when={showRowNums()}>
        <span class="tln">#</span>
      </Show>
      <For each={cols()}>
        {(c) => (
          <span
            class="tcell th"
            classList={{ tkey: opts.keys.includes(c), tunimpcol: opts.unimportant.includes(c) }}
            style={{ width: `${widthOf(c)}px` }}
            title="Click to toggle as key column; right-click for column options"
            onClick={() => toggleCol("keys", c)}
            onContextMenu={(e) => onHeaderContext(e, c)}
          >
            {opts.keys.includes(c) ? "🔑 " : ""}
            {colName(c)}
          </span>
        )}
      </For>
    </div>
  );

  /** The selected row of the selected side, with every column (the Details pane). */
  const details = () => {
    const r = result();
    const row = r?.rows[sel()];
    const s = selSide();
    const n = lineOf(s, sel());
    const cells = n !== undefined ? sideRows(s)[n] : undefined;
    return (
      <div class="tdetails">
        <div class="tdrow th">
          <span class="tdlab" />
          <For each={cols()}>
            {(c) => (
              <span class="tcell th" classList={{ tkey: opts.keys.includes(c) }} style={{ width: `${widthOf(c)}px` }}>
                {colName(c)}
              </span>
            )}
          </For>
        </div>
        <div class="tdrow" classList={{ [`k-${row ? kindOf(row) : "same"}`]: true }}>
          <span class="tdlab">{s === 0 ? "Left" : "Right"}{n !== undefined ? ` ${n + 1}` : ""}</span>
          <For each={cols()}>
            {(c) => (
              <span class="tcell" classList={cellClass(row, c, !cells)} style={{ width: `${widthOf(c)}px` }} title={cells?.[c] ?? ""}>
                {cells?.[c] ?? ""}
              </span>
            )}
          </For>
        </div>
      </div>
    );
  };

  const numInput = (v: number, set: (n: number) => void) => (
    <input type="number" class="num" min={0} step="any" value={v} onChange={(e) => set(Math.max(0, parseFloat(e.currentTarget.value) || 0))} />
  );

  const sheetLabel = (sh: { left?: string; right?: string }) => (sh.left && sh.right && sh.left !== sh.right ? `${sh.left} ↔ ${sh.right}` : sh.left ?? sh.right ?? "");

  return (
    <div class="view" ref={(el) => dropTarget(el, sideDrop({ el: () => el, folders: false, sides: SIDES, apply: (p) => void setPaths(p) }))}>
      <div class="toolbar">
        <SessionButtons tab={tab()} />
        <div class="seg">
          <Btn title="All: show all rows" active={filter() === "all"} onClick={() => setFilter("all")}>All</Btn>
          <Btn title="Diffs: show differences only" active={filter() === "diffs"} onClick={() => setFilter("diffs")}>≠ Diffs</Btn>
          <Btn title="Same: show matching rows only" active={filter() === "same"} onClick={() => setFilter("same")}>= Same</Btn>
        </div>
        <Btn title="Minor: ignore unimportant differences (treat them as same)" active={minor()} onClick={() => setMinor(!minor())}>Minor</Btn>
        <Btn title="Rules: session settings (columns, rows, sheets, format)" active={settingsPage() !== null} onClick={() => setSettingsPage(settingsPage() ? null : "columns")}>⚖ Rules</Btn>
        <button class="tb-btn" title="Format: delimiter, header row, type and regional settings" onClick={(e) => dropDown(e.currentTarget, tab().id, formatItems())}>
          ▦ Format ▾
        </button>
        <span class="sep" />
        <Btn title="Copy: copy selected rows (or the selected cell) to the clipboard" kbd={displayKeys("Ctrl+C")} disabled={!selected().length} onClick={copy}>⎘ Copy</Btn>
        <Btn title="Undo" kbd={displayKeys("Ctrl+Z")} disabled={!undoStack.length && !anyDirty()} onClick={() => restore(undoStack, redoStack)}>↶ Undo</Btn>
        <Btn title="Save edited sides" kbd={displayKeys("Ctrl+S")} disabled={!anyDirty()} onClick={() => void saveAll()}>💾 Save</Btn>
        <span class="sep" />
        <Btn title="Next difference" kbd={displayKeys("Ctrl+N")} onClick={() => nav(1)}>▼ Next Diff</Btn>
        <Btn title="Previous difference" kbd={displayKeys("Ctrl+P")} onClick={() => nav(-1)}>▲ Prev Diff</Btn>
        <span class="sep" />
        <Btn title="Swap sides" onClick={() => void swap()}>⇄ Swap</Btn>
        <Btn title="Reload files" kbd="F5" onClick={() => void reload()}>⟳ Reload</Btn>
      </div>
      <Show when={findOpen()}>
        <FindBar
          query={findQuery()}
          onQuery={setFindQuery}
          matchCase={findCase()}
          onMatchCase={setFindCase}
          regex={findRegex()}
          onRegex={setFindRegex}
          onFind={find}
          onClose={() => (setFindOpen(false), setReplaceOpen(false))}
          replace={replaceOpen() ? { value: replaceText(), onValue: setReplaceText, onReplace: replaceCurrent, onReplaceAll: replaceAll } : undefined}
        />
      </Show>
      <div class="paths two">
        <PathBar side={0} value={left()} title={tab().titles?.[0]} onCommit={(p) => void setPath(0, p)} dirty={dirty()[0]} onSave={() => void saveSide(0)} saveTitle="Save left table" />
        <PathBar side={1} value={right()} title={tab().titles?.[1]} onCommit={(p) => void setPath(1, p)} dirty={dirty()[1]} onSave={() => void saveSide(1)} saveTitle="Save right table" />
      </div>
      <Show when={(result()?.sheets.length ?? 0) > 1}>
        <div class="sheet-tabs" role="tablist">
          <For each={result()!.sheets}>
            {(sh, i) => (
              <button class="sheet-tab" role="tab" classList={{ active: result()!.sheet === i() }} aria-selected={result()!.sheet === i()} onClick={() => void showSheet(i())}>
                <span class={`sheet-dot ${SHEET_DOT[sh.status] ?? ""}`} title={sh.status} /> {sheetLabel(sh)}
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={error()}>
        <div class="banner err">{error()}</div>
      </Show>
      <div class="tpanes" ref={panes} onContextMenu={onContext}>
        <For each={[0, 1] as const}>
          {(s) => (
            <>
              <Show when={s === 1}>
                <div class="tsplit" title="Drag to resize the sides" onPointerDown={startSplit} />
              </Show>
              <div
                class="tscroll tpane2"
                style={s === 0 ? { flex: `0 0 calc(${split()}% - 3px)` } : undefined}
                ref={(el) => (s === 0 ? (scroller = el) : (rightPane = el))}
                {...paneFocus.paneProps(s)}
                onScroll={(e) => onPaneScroll(e.currentTarget, s === 0 ? rightPane : scroller)}
              >
                <div class="theader" style={{ width: `${gridWidth()}px` }}>
                  {headerSide()}
                </div>
                <div style={{ height: `${rows().length * editorRowHeight()}px`, position: "relative", width: `${gridWidth()}px` }}>
                  <Index each={win()}>
                    {(it) => {
                      const r = () => result()!.rows[it().ri];
                      return (
                        <div class="trow2" classList={{ [`k-${r().k}`]: true, sel: selSet().has(it().ri) }} style={{ top: `${it().i * editorRowHeight()}px` }}>
                          {side(s, it().ri)}
                        </div>
                      );
                    }}
                  </Index>
                </div>
              </div>
            </>
          )}
        </For>
      </div>
      <Show when={showDetails() && result()}>{details()}</Show>
      <div class="statusbar">
        <Show when={message()}>
          <span>{message()}</span>
        </Show>
        <Show when={result()}>
          <span>
            {result()!.rows.length} rows · <span class="st-same">{counts().same} same</span> · <span class="st-diff">{counts().changed} changed</span> ·{" "}
            <span class="st-unimp">{counts().unimportant} unimportant</span> · <span class="st-orphan">{counts().left} left-only · {counts().right} right-only</span> ·
            {opts.fixedWidths?.length ? " fixed width" : ` delimiter “${result()!.delimiter === "\t" ? "Tab" : result()!.delimiter}”`}
          </span>
        </Show>
      </div>
      <Show when={settingsPage()}>
        {(pg) => (
          <TableSettings
            page={pg()}
            onPage={setSettingsPage}
            opts={opts}
            setOpts={setOpts}
            result={result()}
            numInput={numInput}
            onApply={apply}
            onClose={() => setSettingsPage(null)}
          />
        )}
      </Show>
    </div>
  );
}

const PAGES: readonly (readonly [SettingsPage, string])[] = [
  ["columns", "Columns"],
  ["rows", "Rows"],
  ["sheets", "Sheets"],
  ["type", "Format › Type"],
  ["regional", "Format › Regional"],
];

/** Session Settings and Format pages of Table Compare. */
function TableSettings(props: {
  page: SettingsPage;
  onPage: (p: SettingsPage) => void;
  opts: TableOptions;
  setOpts: (k: keyof TableOptions, v: never) => void;
  result: TableResult | null;
  numInput: (v: number, set: (n: number) => void) => JSX.Element;
  onApply: (reread?: boolean) => void;
  onClose: () => void;
}) {
  const o = () => props.opts;
  const set = <K extends keyof TableOptions>(k: K, v: TableOptions[K], reread = false) => {
    props.setOpts(k, v as never);
    props.onApply(reread);
  };
  const leftSheets = () => [...new Set((props.result?.sheets ?? []).map((s) => s.left).filter((x): x is string => !!x))];
  const rightSheets = () => [...new Set((props.result?.sheets ?? []).map((s) => s.right).filter((x): x is string => !!x))];
  const sheetPairs = () => o().sheetPairs?.length ? o().sheetPairs! : (props.result?.sheets ?? []).map((s) => ({ left: s.left ?? null, right: s.right ?? null }));
  const setPair = (i: number, side: "left" | "right", v: string) =>
    set("sheetPairs", sheetPairs().map((p, j) => (j === i ? { ...p, [side]: v || null } : p)), true);
  const movePair = (i: number, d: number) => {
    const list = [...sheetPairs()];
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    set("sheetPairs", list, true);
  };
  const lh = () => props.result?.leftHeader ?? [];
  const rh = () => props.result?.rightHeader ?? [];
  const width = (h: readonly string[], cols: readonly (number | null)[]) => Math.max(h.length, ...cols.map((c) => (c ?? -1) + 1), 0);
  const colPairs = (): [number | null, number | null][] =>
    o().columnPairs?.length ? o().columnPairs! : (props.result?.leftCols ?? []).map((l, i) => [l, props.result?.rightCols[i] ?? null]);
  const setColPair = (i: number, side: 0 | 1, v: string) => {
    const col = v === "" ? null : Number(v);
    set("columnPairs", colPairs().map((p, j): [number | null, number | null] => {
      if (j !== i) return p;
      return side === 0 ? [col, p[1]] : [p[0], col];
    }));
  };
  const colOptions = (h: readonly string[], n: number) => Array.from({ length: n }, (_, c) => [String(c), h[c] ? `${c + 1}: ${h[c]}` : `Column ${c + 1}`] as const);
  const kindAt = (c: number) => o().columnKinds?.[c] ?? "";
  const setKind = (c: number, k: string) => {
    const kinds = [...(o().columnKinds ?? [])];
    kinds[c] = k;
    set("columnKinds", kinds);
  };
  const toggleIn = (k: "keys" | "unimportant", c: number, on: boolean) => set(k, on ? [...new Set([...o()[k], c])].sort((a, b) => a - b) : o()[k].filter((x) => x !== c));

  const pages: Record<SettingsPage, () => JSX.Element> = {
    columns: () => (
      <>
        <label class="opt-row">
          <span class="opt-label">Align columns:</span>
          <select value={o().columnPairs?.length ? "custom" : o().columnAlign || "position"} onChange={(e) => (e.currentTarget.value === "custom" ? set("columnPairs", colPairs()) : (props.setOpts("columnPairs", [] as never), set("columnAlign", e.currentTarget.value)))}>
            <option value="position">By position</option>
            <option value="name">By column name (needs a header row)</option>
            <option value="custom">Custom</option>
          </select>
        </label>
        <strong>Default handling</strong>
        <label class="opt-check"><input type="checkbox" checked={o().ignoreCase} onChange={(e) => set("ignoreCase", e.currentTarget.checked)} /> Case differences are unimportant</label>
        <label class="opt-check"><input type="checkbox" checked={o().trim} onChange={(e) => set("trim", e.currentTarget.checked)} /> Whitespace differences are unimportant</label>
        <label class="opt-row">
          <span class="opt-label">Numeric tolerance:</span>
          {props.numInput(o().numTolerance, (n) => set("numTolerance", n))}
          <select value={o().numRelative ? "rel" : "abs"} onChange={(e) => set("numRelative", e.currentTarget.value === "rel")}>
            <option value="abs">absolute</option>
            <option value="rel">relative (%)</option>
          </select>
        </label>
        <table class="opt-table">
          <thead><tr><th>#</th><th>Left column</th><th>Right column</th><th>Key</th><th>Unimportant</th><th>Compare as</th></tr></thead>
          <tbody>
            <For each={colPairs()}>
              {(p, i) => (
                <tr>
                  <td>{i() + 1}</td>
                  <td>
                    <select disabled={!o().columnPairs?.length} value={p[0] === null ? "" : String(p[0])} onChange={(e) => setColPair(i(), 0, e.currentTarget.value)}>
                      <option value="">(none)</option>
                      <For each={colOptions(lh(), width(lh(), props.result?.leftCols ?? []))}>{([v, l]) => <option value={v}>{l}</option>}</For>
                    </select>
                  </td>
                  <td>
                    <select disabled={!o().columnPairs?.length} value={p[1] === null ? "" : String(p[1])} onChange={(e) => setColPair(i(), 1, e.currentTarget.value)}>
                      <option value="">(none)</option>
                      <For each={colOptions(rh(), width(rh(), props.result?.rightCols ?? []))}>{([v, l]) => <option value={v}>{l}</option>}</For>
                    </select>
                  </td>
                  <td><input type="checkbox" checked={o().keys.includes(i())} onChange={(e) => toggleIn("keys", i(), e.currentTarget.checked)} /></td>
                  <td><input type="checkbox" checked={o().unimportant.includes(i())} disabled={o().keys.includes(i())} onChange={(e) => toggleIn("unimportant", i(), e.currentTarget.checked)} /></td>
                  <td>
                    <select value={kindAt(i())} onChange={(e) => setKind(i(), e.currentTarget.value)}>
                      <For each={COLUMN_KINDS}>{([k, l]) => <option value={k}>{l}</option>}</For>
                    </select>
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
        <Show when={o().columnPairs?.length}>
          <div class="opt-row">
            <button onClick={() => set("columnPairs", [...colPairs(), [null, null]])}>Add Column</button>
            <button onClick={() => set("columnPairs", colPairs().filter((p) => p[0] !== null || p[1] !== null))}>Tidy</button>
            <button onClick={() => set("columnPairs", [])}>Reset</button>
          </div>
        </Show>
      </>
    ),
    rows: () => (
      <>
        <label class="opt-row" title="Columns used to match rows between files (comma separated, 1-based). Empty = align by content.">
          <span class="opt-label">Key columns:</span>
          <input style={{ width: "6em" }} value={o().keys.map((k) => k + 1).join(",")} onChange={(e) => set("keys", parseCols(e.currentTarget.value))} />
        </label>
        <label class="opt-row" title="How rows line up when no key columns are set">
          <span class="opt-label">Row alignment:</span>
          <select value={o().rowAlign || "patience"} disabled={o().keys.length > 0} onChange={(e) => set("rowAlign", e.currentTarget.value)}>
            <option value="patience">Patience Diff</option>
            <option value="standard">Standard</option>
            <option value="myers">Myers O(ND)</option>
            <option value="none">Unaligned (by position)</option>
          </select>
        </label>
        <label class="opt-check"><input type="checkbox" checked={!!o().sortRows} onChange={(e) => set("sortRows", e.currentTarget.checked)} /> Sort rows before alignment</label>
        <p class="muted small">With key columns, rows are matched by key and listed in key order.</p>
      </>
    ),
    sheets: () => (
      <>
        <label class="opt-row">
          <span class="opt-label">Align sheets:</span>
          <select value={o().sheetPairs?.length ? "custom" : o().sheetAlign || "name"} onChange={(e) => (e.currentTarget.value === "custom" ? set("sheetPairs", sheetPairs(), true) : (props.setOpts("sheetPairs", [] as never), set("sheetAlign", e.currentTarget.value, true)))}>
            <option value="name">By name</option>
            <option value="order">By order</option>
            <option value="custom">Custom</option>
          </select>
        </label>
        <table class="opt-table">
          <thead><tr><th>Left sheet</th><th>Right sheet</th><th /></tr></thead>
          <tbody>
            <For each={sheetPairs()}>
              {(p, i) => (
                <tr>
                  <td>
                    <select disabled={!o().sheetPairs?.length} value={p.left ?? ""} onChange={(e) => setPair(i(), "left", e.currentTarget.value)}>
                      <option value="">(none)</option>
                      <For each={leftSheets()}>{(n) => <option value={n}>{n}</option>}</For>
                    </select>
                  </td>
                  <td>
                    <select disabled={!o().sheetPairs?.length} value={p.right ?? ""} onChange={(e) => setPair(i(), "right", e.currentTarget.value)}>
                      <option value="">(none)</option>
                      <For each={rightSheets()}>{(n) => <option value={n}>{n}</option>}</For>
                    </select>
                  </td>
                  <td class="nowrap">
                    <Show when={o().sheetPairs?.length}>
                      <button class="icon-btn" title="Move up" onClick={() => movePair(i(), -1)}>▲</button>
                      <button class="icon-btn" title="Move down" onClick={() => movePair(i(), 1)}>▼</button>
                    </Show>
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
        <Show when={o().sheetPairs?.length}>
          <div class="opt-row">
            <button onClick={() => set("sheetPairs", [...sheetPairs(), { left: null, right: null }], true)}>Add Pair</button>
            <button onClick={() => set("sheetPairs", sheetPairs().filter((p) => p.left || p.right), true)}>Tidy</button>
          </div>
        </Show>
      </>
    ),
    type: () => (
      <>
        <label class="opt-row">
          <span class="opt-label">Delimiter:</span>
          <select value={o().delimiter} disabled={!!o().fixedWidths?.length} onChange={(e) => set("delimiter", e.currentTarget.value, true)}>
            <For each={DELIMS}>{([d, l]) => <option value={d}>{l}</option>}</For>
          </select>
        </label>
        <label class="opt-row" title="Column widths in characters (comma separated). Empty = delimited data.">
          <span class="opt-label">Fixed widths:</span>
          <input style={{ width: "12em" }} value={(o().fixedWidths ?? []).join(",")} placeholder="e.g. 10,8,20" onChange={(e) => set("fixedWidths", e.currentTarget.value.split(LIST_SEP).map(Number).filter((n) => n > 0), true)} />
        </label>
        <label class="opt-row">
          <span class="opt-label">Text qualifier:</span>
          <select value={o().quote ?? '"'} onChange={(e) => set("quote", e.currentTarget.value, true)}>
            <option value={'"'}>" (double quote)</option>
            <option value="'">' (single quote)</option>
            <option value="">(none)</option>
          </select>
        </label>
        <label class="opt-check"><input type="checkbox" checked={!!o().mergeDelimiters} onChange={(e) => set("mergeDelimiters", e.currentTarget.checked, true)} /> Treat consecutive delimiters as one</label>
        <label class="opt-check"><input type="checkbox" checked={!!o().trimFields} onChange={(e) => set("trimFields", e.currentTarget.checked, true)} /> Remove surrounding whitespace</label>
        <label class="opt-check"><input type="checkbox" checked={o().header} onChange={(e) => set("header", e.currentTarget.checked, true)} /> First line contains column names</label>
      </>
    ),
    regional: () => (
      <>
        <label class="opt-row">
          <span class="opt-label">Decimal separator:</span>
          <select value={o().decimalSep ?? "."} onChange={(e) => set("decimalSep", e.currentTarget.value)}>
            <option value=".">. (period)</option>
            <option value=",">, (comma)</option>
          </select>
        </label>
        <label class="opt-row">
          <span class="opt-label">Thousands separator:</span>
          <select value={o().thousandsSep ?? ","} onChange={(e) => set("thousandsSep", e.currentTarget.value)}>
            <option value=",">, (comma)</option>
            <option value=".">. (period)</option>
            <option value={" "}>(no-break space)</option>
            <option value="'">' (apostrophe)</option>
            <option value="">(none)</option>
          </select>
        </label>
        <label class="opt-row" title="Cells that both read as dates in this order compare by date (ISO yyyy-mm-dd always reads as a date)">
          <span class="opt-label">Date order:</span>
          <select value={o().dateOrder ?? ""} onChange={(e) => set("dateOrder", e.currentTarget.value)}>
            <option value="">Don't compare dates</option>
            <option value="ymd">Year, month, day</option>
            <option value="mdy">Month, day, year</option>
            <option value="dmy">Day, month, year</option>
          </select>
        </label>
        <p class="muted small">Date separators -, / and . are all accepted.</p>
      </>
    ),
  };
  return (
    <Modal title="Table Compare Settings" onClose={props.onClose} wide>
      <div class="seg tabs">
        <For each={PAGES}>{([p, label]) => <button class="tb-btn" classList={{ active: props.page === p }} onClick={() => props.onPage(p)}>{label}</button>}</For>
      </div>
      {/* Keyed on the page so switching pages renders the new one. */}
      <div class="table-settings">
        <For each={[props.page]}>{(p) => pages[p]()}</For>
      </div>
      <div class="modal-foot">
        <span class="spacer" />
        <button class="primary" onClick={props.onClose}>Close</button>
      </div>
    </Modal>
  );
}
