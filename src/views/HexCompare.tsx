import { createEffect, createMemo, createResource, createSignal, Index, on, onCleanup, onMount, Show } from "solid-js";
import { api, errText, fmtSize, type HexAlign, type HexAlignment } from "../api";
import { Btn, editorRowHeight, PathBar, usePaneFocus, useViewport } from "../components/common";
import { promptText } from "../components/Prompt";
import { displayKeys, registerCommands } from "../commands";
import { showContextMenu } from "../components/ContextMenu";
import { externalCommands, sideOf } from "../components/external";
import { SessionButtons } from "../components/SessionTools";
import { HexFindBar, HexLayoutDialog, HexValues, type HexAddrFormat, type HexLayout, type HexValuesMode } from "../components/HexTools";
import { persistSession, reportComparison, updateTab, type Tab } from "../store";
import { hexStatus } from "../comparisonStatus";
import { hexInfo } from "../components/InfoDialog";
import { sessionCommands } from "./sessionMenu";
import { dropTarget, sideDrop } from "../fileDrop";
import { ask, isEmbedded, readText, save as saveDialog, writeText } from "../host";
import { settings } from "../settings";
import { formatHex, indexOfBytes, parseHex, patternOf, replaceAllBytes, searchBytes, spliceBytes, type SearchMode } from "../hexData";

/** Bytes per cached page (64 KB). */
const PAGE = 65536;
/** Largest file (per side) that can be edited (16 MB); editing holds both files in memory. */
const EDIT_LIMIT = 16777216;
/** Most bytes one `read_bytes` call returns (4 MB). */
const READ_CAP = 4194304;
const REALIGN_DELAY_MS = 120;
const HEX_RADIX = 16;
const BYTE_DIGITS = 2;
const HEX_ADDR_DIGITS = 8;
const DEC_ADDR_DIGITS = 10;
const NIBBLE_BITS = 4;
const HIGH_NIBBLE = 0xf0;
const LOW_NIBBLE = 0x0f;
const MAX_BYTE = 0xff;
const FIRST_PRINTABLE = 0x20;
const DELETE_CHAR = 0x7f;
const DEFAULT_WIDTH = 16;
const NARROW_WIDTH = 8;
const WIDE_WIDTH = 32;
const WIDTH_PRESETS = [NARROW_WIDTH, DEFAULT_WIDTH, WIDE_WIDTH];
const SIDES = 2;
/** Over-Under shows each aligned row as two lines, left above right. */
const OVER_UNDER_LINES = 2;
/** A revealed row is placed this fraction of the view height from the top (1/3). */
const REVEAL_DIVISOR = 3;
const LEFT_BUTTON = 1;

/** Map entry kinds, as the engine reports them. */
const SAME = 0;
const LEFT_ONLY = 1;
const RIGHT_ONLY = 2;
const DIFFERENT = 3;

type Side = 0 | 1;

/** Lazily reads 64 KB pages of a file and caches them. */
function pageCache(path: () => string) {
  const pages = new Map<number, Uint8Array>();
  const pending = new Set<number>();
  const [version, setVersion] = createSignal(0);
  let gen = 0;
  let cachedPath = "";
  const load = async (file: string, p: number, g: number) => {
    let bytes: Uint8Array;
    try {
      bytes = await api.readBytes(file, p * PAGE, PAGE);
    } catch {
      bytes = new Uint8Array();
    }
    if (g === gen) {
      pages.set(p, bytes);
      pending.delete(p);
    }
    setVersion((v) => v + 1);
  };
  const get = (offset: number): number | undefined => {
    version();
    if (path() !== cachedPath) {
      cachedPath = path();
      gen++;
      pages.clear();
      pending.clear();
    }
    const p = Math.floor(offset / PAGE);
    const page = pages.get(p);
    if (page) return page[offset - p * PAGE];
    if (!pending.has(p) && path()) {
      pending.add(p);
      void load(path(), p, gen);
    }
    return undefined;
  };
  const reset = () => {
    gen++;
    pages.clear();
    pending.clear();
    setVersion((v) => v + 1);
  };
  return { get, reset };
}

const hex2 = (b: number | undefined) => (b === undefined ? "  " : b.toString(HEX_RADIX).padStart(BYTE_DIGITS, "0").toUpperCase());
const isPrintable = (b: number) => b >= FIRST_PRINTABLE && b < DELETE_CHAR;
const printable = (b: number | undefined) => {
  if (b === undefined) return " ";
  return isPrintable(b) ? String.fromCharCode(b) : "·";
};
/** Bytes as one character each (Latin-1), for copying the text column. */
const latin1 = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");

/** Index of the last element whose key is <= v (keys ascending), searching [lo, hi]; -1 when none. */
function floorIndex(keys: number[], v: number, lo = 0, hi = keys.length - 1, ans = -1): number {
  if (lo > hi) return ans;
  const m = (lo + hi) >> 1;
  return keys[m] <= v ? floorIndex(keys, v, m + 1, hi, m) : floorIndex(keys, v, lo, m - 1, ans);
}

/** Precomputed geometry of an aligned map. */
interface Layout {
  /** Per map entry: first slot, left offset, right offset. */
  slot: number[];
  lOff: number[];
  rOff: number[];
  kind: number[];
  /** Blocks: runs of entries that are all same or all different, each starting a new row. */
  blocks: { slot: number; end: number; diff: boolean }[];
  slots: number;
}

function layoutOf(h: HexAlignment): Layout {
  const L: Layout = { slot: [], lOff: [], rOff: [], kind: [], blocks: [], slots: 0 };
  let s = 0;
  let l = 0;
  let r = 0;
  h.map.forEach(([k, n]) => {
    L.slot.push(s);
    L.lOff.push(l);
    L.rOff.push(r);
    L.kind.push(k);
    const diff = k !== SAME;
    const last = L.blocks[L.blocks.length - 1];
    if (last && last.diff === diff) last.end = s + n;
    else L.blocks.push({ slot: s, end: s + n, diff });
    s += n;
    if (k !== RIGHT_ONLY) l += n;
    if (k !== LEFT_ONLY) r += n;
  });
  L.slots = s;
  return L;
}

const KIND_LABEL = ["Same", "Left orphan", "Right orphan", "Different"];
/** Map kinds that hold no byte of a side: right orphans have no left byte, left orphans no right byte. */
const MISSING_ON: [number, number] = [RIGHT_ONLY, LEFT_ONLY];

/** Edit position: a byte offset in one file, the nibble being typed and the column typed into. */
interface Caret {
  side: Side;
  off: number;
  nib: 0 | 1;
  col: "hex" | "text";
  /** Aligned slot that was clicked or revealed, when it still shows this offset (for gaps). */
  slot?: number;
}

/** One undoable change: `removed` bytes at `at` replaced by `inserted`. */
interface EditOp {
  side: Side;
  at: number;
  removed: Uint8Array;
  inserted: Uint8Array;
  before: Caret | null;
  after: Caret;
}

interface HexOptions {
  align?: HexAlign;
  width?: number;
  group?: number;
  addr?: HexAddrFormat;
  showAddr?: boolean;
  layout?: HexLayout;
  values?: HexValuesMode;
}

export default function HexCompare(props: { tab: Tab; active: boolean }) {
  const tab = () => props.tab;
  const left = () => tab().paths[0] ?? "";
  const right = () => tab().paths[1] ?? "";
  const [filter, setFilter] = createSignal<"all" | "diffs" | "same">("all");
  const [ctxSide, setCtxSide] = createSignal<Side>(0);
  const paneFocus = usePaneFocus<Side>(0, setCtxSide);
  const hexOpts = () => (tab().options.hex as HexOptions | undefined) ?? {};
  const setHexOpt = (patch: HexOptions) => {
    const options = { ...tab().options, hex: { ...hexOpts(), ...patch } };
    updateTab(tab().id, { options });
    void persistSession({ ...tab(), options });
  };
  const align = (): HexAlign => hexOpts().align ?? "complete";
  const setAlign = (a: HexAlign) => setHexOpt({ align: a });
  const width = () => hexOpts().width ?? DEFAULT_WIDTH;
  const setWidth = (w: number) => setHexOpt({ width: w });
  const group = () => hexOpts().group ?? 1;
  const addrFormat = (): HexAddrFormat => hexOpts().addr ?? "hex";
  const showAddr = () => hexOpts().showAddr ?? true;
  const over = () => hexOpts().layout === "over";
  const valuesMode = (): HexValuesMode => hexOpts().values ?? "off";
  const toggleValues = (m: HexValuesMode) => setHexOpt({ values: valuesMode() === m ? "off" : m });
  const rowH = () => (over() ? OVER_UNDER_LINES : 1) * editorRowHeight();
  const [layoutOpen, setLayoutOpen] = createSignal(false);
  const [message, setMessage] = createSignal("");

  const lc = pageCache(left);
  const rc = pageCache(right);
  let comparisonSeq = 0;
  onCleanup(() => { comparisonSeq++; });
  const [diff, { refetch }] = createResource(
    () => [left(), right(), align()] as const,
    async ([l, r, a]): Promise<HexAlignment | { error: string } | null> => {
      const seq = ++comparisonSeq;
      if (!l || !r) return null;
      try {
        const result = await api.hexAlign(l, r, a);
        if (seq === comparisonSeq) reportComparison(tab(), [l, r], hexStatus(result));
        return result;
      } catch (e) {
        if (seq === comparisonSeq) reportComparison(tab(), [l, r], { status: "error", error: errText(e) });
        return { error: errText(e) };
      }
    },
  );
  const fileHd = () => {
    const d = diff();
    return d && !("error" in d) ? d : null;
  };

  // ---- Editing state: both files are held in memory once anything is edited ----
  const [bufs, setBufs] = createSignal<[Uint8Array | null, Uint8Array | null]>([null, null]);
  const [bufVer, setBufVer] = createSignal(0);
  /** Alignment of the edited buffers; null while the files are unedited. */
  const [edited, setEdited] = createSignal<HexAlignment | null>(null);
  const [hist, setHist] = createSignal<{ ops: EditOp[]; pos: number }>({ ops: [], pos: 0 });
  /** History position each side was last saved at; -1 when that state was undone and overwritten. */
  const [savedPos, setSavedPos] = createSignal<[number, number]>([0, 0]);
  const [insertMode, setInsertMode] = createSignal(false);
  const [caret, setCaret] = createSignal<Caret | null>(null);
  const [anchor, setAnchor] = createSignal<number | null>(null);

  const hd = () => edited() ?? fileHd();
  const layout = createMemo(() => (hd() ? layoutOf(hd()!) : null));
  const loaded = () => !!bufs()[0] && !!bufs()[1];
  const sizeOf = (s: Side) => bufs()[s]?.length ?? (s ? hd()?.rightSize : hd()?.leftSize) ?? 0;
  const byteAt = (s: Side, off: number): number | undefined => {
    bufVer();
    const b = bufs()[s];
    return b ? b[off] : (s ? rc : lc).get(off);
  };
  const readOnly = (s: Side) => !!tab().readOnly?.[s];
  const canEditSide = (s: Side) => !isEmbedded() && !readOnly(s);

  const dirtySide = (s: Side) => {
    const { ops, pos } = hist();
    const sp = savedPos()[s];
    if (sp < 0) return true;
    return ops.slice(Math.min(sp, pos), Math.max(sp, pos)).some((o) => o.side === s);
  };
  const anyDirty = () => dirtySide(0) || dirtySide(1);
  createEffect(() => updateTab(tab().id, { dirty: anyDirty() }));

  function resetEditing() {
    setBufs([null, null]);
    setEdited(null);
    setHist({ ops: [], pos: 0 });
    setSavedPos([0, 0]);
    setAnchor(null);
  }

  async function readAll(path: string, size: number): Promise<Uint8Array> {
    const starts = Array.from({ length: Math.ceil(size / READ_CAP) }, (_, i) => i * READ_CAP);
    const parts = await Promise.all(starts.map((o) => api.readBytes(path, o, Math.min(READ_CAP, size - o))));
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    parts.reduce((o, p) => (out.set(p, o), o + p.length), 0);
    return out;
  }

  async function loadBoth(h: HexAlignment): Promise<boolean> {
    try {
      const [l, r] = await Promise.all([readAll(left(), h.leftSize), readAll(right(), h.rightSize)]);
      setBufs([l, r]);
      setEdited(h);
      return true;
    } catch (e) {
      setMessage(`Can't load the files for editing: ${errText(e)}`);
      return false;
    } finally {
      loading = null;
    }
  }

  let loading: Promise<boolean> | null = null;
  /** Loads both files for editing; false (with a message) when that isn't possible. */
  async function ensureLoaded(): Promise<boolean> {
    if (loaded()) return true;
    const h = fileHd();
    if (!h) return false;
    if (Math.max(h.leftSize, h.rightSize) > EDIT_LIMIT) {
      setMessage(`Files larger than ${fmtSize(EDIT_LIMIT)} can't be edited.`);
      return false;
    }
    loading ??= loadBoth(h);
    return loading;
  }

  async function canEdit(s: Side): Promise<boolean> {
    if (isEmbedded()) return setMessage("Editing bytes is available in the desktop app."), false;
    if (readOnly(s)) return setMessage(`The ${s ? "right" : "left"} file is read-only.`), false;
    return ensureLoaded();
  }

  let realignSeq = 0;
  let realignTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(realignTimer));
  async function realign() {
    const [l, r] = bufs();
    if (!l || !r) return;
    const seq = ++realignSeq;
    try {
      const h = await api.hexAlignData(l, r, align());
      if (seq === realignSeq && bufs()[0]) setEdited(h);
    } catch (e) {
      setMessage(`Recompare failed: ${errText(e)}`);
    }
  }
  function scheduleRealign(delay = REALIGN_DELAY_MS) {
    clearTimeout(realignTimer);
    realignTimer = setTimeout(() => void realign(), delay);
  }
  createEffect(on(align, () => loaded() && scheduleRealign(0), { defer: true }));

  function applyOp(op: EditOp, forward: boolean) {
    const [del, ins] = forward ? [op.removed, op.inserted] : [op.inserted, op.removed];
    const b = bufs()[op.side]!;
    if (del.length === ins.length) {
      b.set(ins, op.at);
      setBufVer((v) => v + 1);
    } else {
      const next = [...bufs()] as [Uint8Array | null, Uint8Array | null];
      next[op.side] = spliceBytes(b, op.at, del.length, ins);
      setBufs(next);
    }
    scheduleRealign();
  }

  /** Replaces `del` bytes at `at` on side `s` with `ins` (buffers must be loaded). */
  function edit(s: Side, at: number, del: number, ins: Uint8Array | number[], after: Omit<Caret, "col" | "side"> & Partial<Caret>) {
    const b = bufs()[s];
    if (!b) return;
    const c = caret();
    const op: EditOp = {
      side: s,
      at,
      removed: b.slice(at, at + del),
      inserted: ins instanceof Uint8Array ? ins : Uint8Array.from(ins),
      before: c,
      after: { side: s, col: c?.col ?? "hex", ...after, slot: undefined },
    };
    const { ops, pos } = hist();
    setSavedPos((sp) => sp.map((p) => (p > pos ? -1 : p)) as [number, number]);
    setHist({ ops: [...ops.slice(0, pos), op], pos: pos + 1 });
    applyOp(op, true);
    setCaret(op.after);
    setAnchor(null);
    setMessage("");
  }

  function undo() {
    const { ops, pos } = hist();
    if (!pos) return;
    const op = ops[pos - 1];
    applyOp(op, false);
    setHist({ ops, pos: pos - 1 });
    setCaret(op.before);
    setAnchor(null);
  }

  function redo() {
    const { ops, pos } = hist();
    if (pos >= ops.length) return;
    const op = ops[pos];
    applyOp(op, true);
    setHist({ ops, pos: pos + 1 });
    setCaret(op.after);
    setAnchor(null);
  }

  let scroller!: HTMLDivElement;
  const vp = useViewport(() => scroller);

  onMount(() => {
    if (left() && right()) void persistSession(tab());
  });

  /** Visible blocks and the first row of each. */
  const rows = createMemo(() => {
    const L = layout();
    const w = width();
    const f = filter();
    const blocks = (L?.blocks ?? []).filter((b) => f === "all" || (f === "diffs") === b.diff);
    const first: number[] = [];
    const count = blocks.reduce((n, b) => (first.push(n), n + Math.ceil((b.end - b.slot) / w)), 0);
    return { blocks, first, count };
  });

  /** Slot range [start, end) shown on visible row i. */
  const rowSlots = (i: number): [number, number] => {
    const R = rows();
    const bi = floorIndex(R.first, i);
    if (bi < 0) return [0, 0];
    const b = R.blocks[bi];
    const s = b.slot + (i - R.first[bi]) * width();
    return [s, Math.min(s + width(), b.end)];
  };

  /** Map entry, left and right offsets for an aligned slot. */
  const slotInfo = (slot: number) => {
    const L = layout();
    if (!L) return null;
    const e = floorIndex(L.slot, slot);
    if (e < 0 || slot >= L.slots) return null;
    const d = slot - L.slot[e];
    const k = L.kind[e];
    const hasL = k !== RIGHT_ONLY;
    const hasR = k !== LEFT_ONLY;
    return { k, l: hasL ? L.lOff[e] + d : null, r: hasR ? L.rOff[e] + d : null, lBase: L.lOff[e] + (hasL ? d : 0), rBase: L.rOff[e] + (hasR ? d : 0) };
  };

  /** Offset of side `s` at a slot: its byte there, or the next byte after a gap (the file size past the end). */
  const baseAt = (s: Side, slot: number) => {
    const info = slot < (layout()?.slots ?? 0) ? slotInfo(slot) : null;
    if (!info) return sizeOf(s);
    return s ? info.rBase : info.lBase;
  };

  /** Aligned slot of a byte of side `s`; the slot count for the end of the file, -1 without a comparison. */
  const slotOf = (s: Side, off: number) => {
    const L = layout();
    if (!L) return -1;
    const offs = s ? L.rOff : L.lOff;
    const e = floorIndex(offs, off);
    if (e < 0) return 0;
    const len = (L.slot[e + 1] ?? L.slots) - L.slot[e];
    if (L.kind[e] === MISSING_ON[s] || off >= offs[e] + len) return L.slots;
    return L.slot[e] + off - offs[e];
  };

  /** Slot the caret is shown at. */
  const caretSlot = createMemo(() => {
    const c = caret();
    if (!c) return -1;
    if (c.slot !== undefined && baseAt(c.side, c.slot) === c.off) return c.slot;
    return slotOf(c.side, c.off);
  });
  /** True when the caret sits in a gap of its side (typing there inserts). */
  const atGap = () => {
    const c = caret();
    const info = c && caretSlot() >= 0 ? slotInfo(caretSlot()) : null;
    return !!c && !!info && (c.side ? info.r : info.l) == null;
  };
  /** Selected bytes [start, end) of the caret side, or null. */
  const selRange = (): [number, number] | null => {
    const c = caret();
    const a = anchor();
    if (!c || a === null || a === c.off) return null;
    return [Math.min(a, c.off), Math.max(a, c.off)];
  };

  /** Visible row showing a slot, or -1 when the filter hides it. */
  const rowOfSlot = (slot: number) => {
    const R = rows();
    const bi = floorIndex(R.blocks.map((b) => b.slot), slot);
    const b = R.blocks[bi];
    return b && slot < b.end ? R.first[bi] + Math.floor((slot - b.slot) / width()) : -1;
  };

  const win = createMemo(() => {
    const { start, end } = vp.range(rows().count, rowH());
    return Array.from({ length: Math.max(0, end - start) }, (_, k) => start + k);
  });

  /** Scrolls a slot into view when it is outside the visible rows. */
  function scrollToSlot(slot: number, center = true) {
    const row = rowOfSlot(slot);
    if (row < 0) return;
    const top = row * rowH();
    if (center) scroller.scrollTop = Math.max(0, top - vp.height() / REVEAL_DIVISOR);
    else if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (top + rowH() > scroller.scrollTop + vp.height()) scroller.scrollTop = top + rowH() - vp.height();
  }

  /** Puts the caret on a slot of the focused side and scrolls to it. */
  function reveal(slot: number) {
    const side = caret()?.side ?? paneFocus.focused();
    setCaret({ side, off: baseAt(side, slot), nib: 0, col: caret()?.col ?? "hex", slot });
    setAnchor(null);
    scrollToSlot(slot);
  }

  function gotoDiff(dir: 1 | -1) {
    const bl = layout()?.blocks.filter((b) => b.diff) ?? [];
    if (!bl.length) return;
    const cur = caretSlot();
    const b = dir > 0 ? bl.find((x) => x.slot > cur) : [...bl].reverse().find((x) => x.end <= cur || (x.slot < cur && cur < x.end));
    if (b) reveal(b.slot);
  }

  async function goToOffset() {
    const c = caret();
    const side = c?.side ?? paneFocus.focused();
    const name = side ? "Right" : "Left";
    const v = await promptText("Go To", `${name} file offset (decimal, or hex with 0x prefix):`, c ? `0x${c.off.toString(HEX_RADIX)}` : "");
    if (v == null || !v.trim()) return;
    const off = Number(v.trim());
    if (!Number.isFinite(off) || off < 0 || !layout()) return;
    const o = Math.min(Math.floor(off), Math.max(0, sizeOf(side) - 1));
    setFilter("all");
    setCaret({ side, off: o, nib: 0, col: c?.col ?? "hex" });
    setAnchor(null);
    scrollToSlot(slotOf(side, o));
  }

  // ---- Caret movement ----
  function moveCaret(c: Caret, off: number, extend: boolean, slot?: number) {
    const max = Math.max(0, sizeOf(c.side) - (insertMode() ? 0 : 1));
    if (extend) setAnchor((a) => a ?? c.off);
    else setAnchor(null);
    setCaret({ ...c, off: Math.max(0, Math.min(off, max)), nib: 0, slot });
    const s = caretSlot();
    if (s >= 0) scrollToSlot(s, false);
  }

  function moveBySlots(c: Caret, delta: number, extend: boolean) {
    const slots = layout()?.slots ?? 0;
    const slot = Math.max(0, Math.min(caretSlot() + delta, Math.max(0, slots - 1)));
    moveCaret(c, baseAt(c.side, slot), extend, slot);
  }

  // ---- Typing ----
  /** Edits run one after another, so keys typed while the files load apply in order. */
  let editQueue: Promise<void> = Promise.resolve();
  function enqueue(fn: () => unknown): Promise<void> {
    const prev = editQueue;
    editQueue = (async () => {
      await prev;
      try {
        await fn();
      } catch (e) {
        setMessage(errText(e));
      }
    })();
    return editQueue;
  }

  async function typeByte(value: number, nibble: boolean) {
    const c = caret();
    if (!c || !(await canEdit(c.side))) return;
    const sel = selRange();
    const size = sizeOf(c.side);
    // A typed hex digit fills the high nibble first, then the low one, then moves on.
    const high = value << NIBBLE_BITS;
    const next = nibble ? { off: c.off, nib: 1 as const } : { off: c.off + 1, nib: 0 as const };
    if (sel) return edit(c.side, sel[0], sel[1] - sel[0], [nibble ? high : value], { ...next, off: sel[0] + next.off - c.off });
    if (nibble && c.nib === 1) {
      const b = byteAt(c.side, c.off) ?? 0;
      return edit(c.side, c.off, 1, [(b & HIGH_NIBBLE) | value], { off: c.off + 1, nib: 0 });
    }
    const inserting = insertMode() || atGap() || c.off >= size;
    const kept = inserting ? 0 : (byteAt(c.side, c.off) ?? 0) & LOW_NIBBLE;
    edit(c.side, c.off, inserting ? 0 : 1, [nibble ? high | kept : value], next);
  }

  async function deleteBytes(back: boolean) {
    const c = caret();
    if (!c || !(await canEdit(c.side))) return;
    const sel = selRange();
    if (sel) return edit(c.side, sel[0], sel[1] - sel[0], [], { off: sel[0], nib: 0 });
    if (back && c.off > 0) return edit(c.side, c.off - 1, 1, [], { off: c.off - 1, nib: 0 });
    if (!back && c.off < sizeOf(c.side)) edit(c.side, c.off, 1, [], { off: c.off, nib: 0 });
  }

  const HEX_KEYS = "0123456789abcdef";
  const onKeyDown = (e: KeyboardEvent) => {
    const c = caret();
    if (!c || e.isComposing) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const page = Math.max(1, Math.floor(vp.height() / rowH()) - 1) * width();
    const slot = caretSlot();
    const rowStart = slot - ((slot - (rows().blocks[floorIndex(rows().first, rowOfSlot(slot))]?.slot ?? 0)) % width());
    const nav: Record<string, () => void> = {
      ArrowLeft: () => moveCaret(c, c.off - 1, e.shiftKey),
      ArrowRight: () => moveCaret(c, c.off + 1, e.shiftKey),
      ArrowUp: () => moveBySlots(c, -width(), e.shiftKey),
      ArrowDown: () => moveBySlots(c, width(), e.shiftKey),
      PageUp: () => moveBySlots(c, -page, e.shiftKey),
      PageDown: () => moveBySlots(c, page, e.shiftKey),
      Home: () => (ctrl ? moveCaret(c, 0, e.shiftKey) : moveBySlots(c, rowStart - slot, e.shiftKey)),
      End: () => (ctrl ? moveCaret(c, sizeOf(c.side), e.shiftKey) : moveBySlots(c, rowStart + width() - 1 - slot, e.shiftKey)),
      Insert: () => setInsertMode((m) => !m),
      Tab: () => setCaret({ ...c, col: c.col === "hex" ? "text" : "hex", nib: 0 }),
      Delete: () => void enqueue(() => deleteBytes(false)),
      Backspace: () => void enqueue(() => deleteBytes(true)),
      Escape: () => setAnchor(null),
    };
    const action = nav[e.key];
    if (action && (!ctrl || e.key === "Home" || e.key === "End")) {
      if (e.key === "Escape" && anchor() === null) return;
      e.preventDefault();
      action();
      return;
    }
    if (ctrl || e.altKey || e.key.length !== 1) return;
    const digit = HEX_KEYS.indexOf(e.key.toLowerCase());
    if (c.col === "hex" && digit >= 0) {
      e.preventDefault();
      void enqueue(() => typeByte(digit, true));
    } else if (c.col === "text" && e.key.charCodeAt(0) <= MAX_BYTE) {
      e.preventDefault();
      void enqueue(() => typeByte(e.key.charCodeAt(0), false));
    }
  };

  // ---- Clipboard ----
  function selectedBytes(): Uint8Array | null {
    const c = caret();
    const sel = selRange();
    if (!c || !sel) return null;
    return Uint8Array.from({ length: sel[1] - sel[0] }, (_, i) => byteAt(c.side, sel[0] + i) ?? 0);
  }

  async function copySel() {
    const bytes = selectedBytes();
    if (!bytes) return;
    await writeText(caret()!.col === "text" ? latin1(bytes) : formatHex(bytes));
    setMessage(`Copied ${bytes.length.toLocaleString()} byte(s).`);
  }

  async function cutSel() {
    await copySel();
    await deleteBytes(false);
  }

  async function paste() {
    const c = caret();
    if (!c) return;
    const text = await readText().catch(() => "");
    const bytes = c.col === "hex" ? parseHex(text) : new TextEncoder().encode(text);
    if (!bytes?.length) return setMessage(c.col === "hex" ? "The clipboard doesn't hold hex bytes, such as DE AD BE EF." : "The clipboard is empty.");
    if (!(await canEdit(c.side))) return;
    const sel = selRange();
    const at = sel ? sel[0] : c.off;
    const size = sizeOf(c.side);
    const overwritten = !insertMode() && !atGap() ? Math.min(bytes.length, size - at) : 0;
    const del = sel ? sel[1] - sel[0] : overwritten;
    edit(c.side, at, del, bytes, { off: at + bytes.length, nib: 0 });
  }

  function selectAll() {
    const side = caret()?.side ?? paneFocus.focused();
    setCaret({ side, off: sizeOf(side), nib: 0, col: caret()?.col ?? "hex" });
    setAnchor(0);
  }

  /** Copies the selected bytes, or the difference at the caret, over the matching bytes of side `to`. */
  async function copyToSide(to: Side) {
    const c = caret();
    const from = (1 - to) as Side;
    const sel = selRange();
    const L = layout();
    if (!c || !L) return;
    let range: [number, number] | null = null;
    if (sel) range = [slotOf(c.side, sel[0]), slotOf(c.side, sel[1] - 1) + 1];
    else {
      const b = L.blocks.find((x) => x.diff && x.slot <= caretSlot() && caretSlot() < x.end);
      if (b) range = [b.slot, b.end];
    }
    if (!range) return setMessage("Select bytes, or put the cursor on a difference, to copy them.");
    if (!(await canEdit(to))) return;
    const [s0, s1] = range;
    const src = bufs()[from]!.slice(baseAt(from, s0), baseAt(from, s1));
    const tStart = baseAt(to, s0);
    edit(to, tStart, baseAt(to, s1) - tStart, src, { side: c.side, off: c.side === to ? tStart : baseAt(from, s0), nib: 0, col: c.col });
  }

  // ---- Saving ----
  async function saveSide(s: Side, asPath?: string): Promise<boolean> {
    const b = bufs()[s];
    if (!b) return true;
    const path = asPath ?? tab().paths[s];
    if (!path) return false;
    try {
      await api.writeBytes({
        path,
        data: b,
        backup: settings.backupOnSave && !tab().noBackups,
        backupKind: settings.backupKind,
        backupDir: settings.backupDir || null,
      });
      setSavedPos((sp) => (s ? [sp[0], hist().pos] : [hist().pos, sp[1]]));
      (s ? rc : lc).reset();
      if (path !== tab().paths[s]) {
        const paths = [...tab().paths];
        paths[s] = path;
        updateTab(tab().id, { paths });
        void persistSession({ ...tab(), paths });
      }
      setMessage(`Saved ${path}`);
      return true;
    } catch (e) {
      setMessage(`Save failed: ${errText(e)}`);
      return false;
    }
  }

  const saveAll = async () => {
    if (dirtySide(0)) await saveSide(0);
    if (dirtySide(1)) await saveSide(1);
  };

  async function saveAs() {
    const s = caret()?.side ?? paneFocus.focused();
    if (!(await canEdit(s))) return;
    const p = await saveDialog({ defaultPath: tab().paths[s] || undefined });
    if (p) await saveSide(s, p);
  }

  /** Asks before throwing away unsaved edits; true when it is fine to go on. */
  async function discardOk(what: string) {
    return !anyDirty() || (await ask(`Discard unsaved changes and ${what}?`, { kind: "warning" }));
  }

  const reload = async () => {
    if (!(await discardOk("reload"))) return;
    resetEditing();
    lc.reset();
    rc.reset();
    void refetch();
  };
  const recompare = () => (loaded() ? scheduleRealign(0) : void refetch());
  const swap = async () => {
    if (!(await discardOk("swap sides"))) return;
    resetEditing();
    updateTab(tab().id, { paths: [right(), left()], titles: [tab().titles?.[1] ?? null, tab().titles?.[0] ?? null] });
  };

  // ---- Find and replace ----
  const [findOpen, setFindOpen] = createSignal(false);
  const [replaceOpen, setReplaceOpen] = createSignal(false);
  const [findQuery, setFindQuery] = createSignal("");
  const [replQuery, setReplQuery] = createSignal("");
  const [findMode, setFindMode] = createSignal<SearchMode>("hex");
  const [findCase, setFindCase] = createSignal(false);
  const [findStatus, setFindStatus] = createSignal("");
  let findInput: HTMLInputElement | undefined;
  const openFind = (replace: boolean) => {
    setFindOpen(true);
    setReplaceOpen(replace);
    findInput?.focus();
    findInput?.select();
  };
  const ignoreCase = () => findMode() === "text" && !findCase();
  const needle = () => {
    const n = patternOf(findQuery(), findMode());
    if (!n) setFindStatus(findMode() === "hex" ? "Type hex bytes, such as DE AD BE EF." : "Type the text to find.");
    return n;
  };

  async function find(dir: 1 | -1): Promise<boolean> {
    const n = needle();
    const c = caret();
    const side = c?.side ?? paneFocus.focused();
    if (!n) return false;
    const size = sizeOf(side);
    const b = bufs()[side];
    const path = tab().paths[side];
    const read = (o: number, len: number) => (b ? Promise.resolve(b.subarray(o, o + len)) : api.readBytes(path, o, len));
    const sel = selRange();
    // Forward searches start after the current match (or at the caret); backward ones just before it.
    const forwardFrom = sel ? sel[0] + 1 : c?.off ?? 0;
    const backwardFrom = (sel ? sel[0] : c?.off ?? size) - 1;
    const from = dir > 0 ? forwardFrom : backwardFrom;
    setFindStatus("Searching…");
    try {
      let at = from >= 0 && from < size ? await searchBytes(read, size, n, from, dir, ignoreCase()) : -1;
      let status = "";
      if (at < 0) {
        at = await searchBytes(read, size, n, dir > 0 ? 0 : size, dir, ignoreCase());
        status = at >= 0 ? `Wrapped to the ${dir > 0 ? "start" : "end"}` : "Not found";
      }
      setFindStatus(status);
      if (at < 0) return false;
      setFilter("all");
      setCaret({ side, off: at + n.length, nib: 0, col: findMode() === "text" ? "text" : "hex" });
      setAnchor(at);
      scrollToSlot(slotOf(side, at));
      return true;
    } catch (e) {
      setFindStatus(errText(e));
      return false;
    }
  }

  const replacement = () => (replQuery() ? patternOf(replQuery(), findMode()) : new Uint8Array());

  async function replaceOne() {
    const n = needle();
    const rep = replacement();
    const c = caret();
    const sel = selRange();
    if (!n) return;
    if (!rep) return setFindStatus("Type the replacement as hex bytes, such as DE AD.");
    // Replace only when the selection is a match (as Find Next leaves it); otherwise just find one.
    if (c && sel && sel[1] - sel[0] === n.length && (await canEdit(c.side)) && !indexOfBytes(bufs()[c.side]!.subarray(sel[0], sel[1]), n, 0, ignoreCase())) {
      edit(c.side, sel[0], n.length, rep, { off: sel[0] + rep.length, nib: 0 });
    }
    await find(1);
  }

  async function replaceAll() {
    const n = needle();
    const rep = replacement();
    const side = caret()?.side ?? paneFocus.focused();
    if (!n) return;
    if (!rep) return setFindStatus("Type the replacement as hex bytes, such as DE AD.");
    if (!(await canEdit(side))) return;
    const old = bufs()[side]!;
    const [next, count] = replaceAllBytes(old, n, rep, ignoreCase());
    if (count) edit(side, 0, old.length, next, { off: 0, nib: 0 });
    setFindStatus(count ? `Replaced ${count.toLocaleString()} occurrence(s)` : "Not found");
  }

  // ---- Commands ----
  const filterCmd = (f: "all" | "diffs" | "same", label: string) => ({
    id: `show-${f}`, menu: "View" as const, group: "filter", label, checked: () => filter() === f, run: () => setFilter(f),
  });
  const ALIGNS: [HexAlign, string][] = [
    ["none", "None"],
    ["fast", "Fast"],
    ["complete", "Complete"],
  ];
  const focusedSide = () => caret()?.side ?? paneFocus.focused();
  registerCommands(tab().id, [
    ...sessionCommands({
      tab,
      title: "Hex Compare",
      report: {
        kind: "hex",
        enabled: () => !!hd(),
        request: () => ({ type: "pair", kind: "hex", left: left() ?? "", right: right() ?? "" }),
      },
      info: { enabled: () => !!hd(), lines: () => hexInfo(hd()!) },
    }),
    { id: "swap", menu: "Session", group: "files", label: "Swap Sides", run: swap },
    { id: "reload", menu: "Session", group: "files", label: "Reload", keys: "F5", run: reload },
    { id: "recompare", menu: "Session", group: "files", label: "Recompare", keys: "Ctrl+F5", run: recompare },
    { id: "save", menu: "File", group: "save", label: "Save", keys: "Ctrl+S", enabled: anyDirty, run: saveAll },
    { id: "save-left", menu: "File", group: "save", label: "Save Left", enabled: () => dirtySide(0), run: () => saveSide(0) },
    { id: "save-right", menu: "File", group: "save", label: "Save Right", enabled: () => dirtySide(1), run: () => saveSide(1) },
    { id: "save-as", menu: "File", group: "save", label: "Save As…", keys: "F12", enabled: () => canEditSide(focusedSide()) && !!hd(), run: saveAs },
    { id: "undo", menu: "Edit", group: "undo", label: "Undo", keys: "Ctrl+Z", enabled: () => hist().pos > 0, run: () => enqueue(undo) },
    { id: "redo", menu: "Edit", group: "undo", label: "Redo", keys: "Ctrl+Y", altKeys: ["Shift+Ctrl+Z"], enabled: () => hist().pos < hist().ops.length, run: () => enqueue(redo) },
    { id: "cut", menu: "Edit", group: "clip", label: "Cut", keys: "Ctrl+X", enabled: () => !!selRange() && canEditSide(focusedSide()), run: () => enqueue(cutSel) },
    { id: "copy", menu: "Edit", group: "clip", label: "Copy", keys: "Ctrl+C", enabled: () => !!selRange(), run: copySel },
    { id: "paste", menu: "Edit", group: "clip", label: "Paste", keys: "Ctrl+V", enabled: () => !!caret() && canEditSide(focusedSide()), run: () => enqueue(paste) },
    { id: "delete", menu: "Edit", group: "clip", label: "Delete", enabled: () => !!caret() && canEditSide(focusedSide()), run: () => enqueue(() => deleteBytes(false)) },
    { id: "select-all", menu: "Edit", group: "sel", label: "Select All", keys: "Ctrl+A", enabled: () => !!hd(), run: selectAll },
    { id: "copy-left", menu: "Edit", group: "copy", label: "Copy to Left", keys: "Ctrl+L", enabled: () => canEditSide(0) && !!hd(), run: () => enqueue(() => copyToSide(0)) },
    { id: "copy-right", menu: "Edit", group: "copy", label: "Copy to Right", keys: "Ctrl+R", enabled: () => canEditSide(1) && !!hd(), run: () => enqueue(() => copyToSide(1)) },
    { id: "insert-mode", menu: "Edit", group: "mode", label: "Insert Mode", checked: insertMode, run: () => setInsertMode((m) => !m) },
    { id: "next-diff", menu: "Search", group: "diff", label: "Next Difference", keys: "Ctrl+N", altKeys: ["Alt+Down"], run: () => gotoDiff(1) },
    { id: "prev-diff", menu: "Search", group: "diff", label: "Previous Difference", keys: "Ctrl+P", altKeys: ["Alt+Up"], run: () => gotoDiff(-1) },
    { id: "find", menu: "Search", group: "find", label: "Find…", keys: "Ctrl+F", inInputs: true, run: () => openFind(false) },
    { id: "replace", menu: "Search", group: "find", label: "Replace…", keys: "Ctrl+H", inInputs: true, run: () => openFind(true) },
    { id: "find-next", menu: "Search", group: "find", label: "Find Next", keys: "F3", run: () => find(1) },
    { id: "find-prev", menu: "Search", group: "find", label: "Find Previous", keys: "Shift+F3", run: () => find(-1) },
    { id: "goto", menu: "Search", group: "go", label: "Go To Offset…", keys: "Ctrl+G", run: goToOffset },
    filterCmd("all", "Show All"),
    filterCmd("diffs", "Show Differences"),
    filterCmd("same", "Show Same"),
    { id: "values-le", menu: "View", group: "values", label: "Little Endian Values", checked: () => valuesMode() === "le", run: () => toggleValues("le") },
    { id: "values-be", menu: "View", group: "values", label: "Big Endian Values", checked: () => valuesMode() === "be", run: () => toggleValues("be") },
    { id: "byte-addresses", menu: "View", group: "layout", label: "Byte Addresses", checked: showAddr, run: () => setHexOpt({ showAddr: !showAddr() }) },
    { id: "layout", menu: "View", group: "layout", label: "Layout…", run: () => setLayoutOpen(true) },
    { id: "layout-side", menu: "View", group: "layout", label: "Side-by-Side Layout", checked: () => !over(), run: () => setHexOpt({ layout: "side" }) },
    { id: "layout-over", menu: "View", group: "layout", label: "Over-Under Layout", checked: over, run: () => setHexOpt({ layout: "over" }) },
    ...WIDTH_PRESETS.map((w) => ({ id: `width-${w}`, menu: "View" as const, group: "width", label: `${w} Bytes per Line`, checked: () => width() === w, run: () => setWidth(w) })),
    ...ALIGNS.map(([a, label]) => ({ id: `align-${a}`, menu: "View" as const, group: "align", label: `Alignment: ${label}`, checked: () => align() === a, run: () => setAlign(a) })),
    ...externalCommands(() => tab().paths[ctxSide()] || undefined),
  ]);
  const onContext = (e: MouseEvent) => {
    const side = e.detail === 0 ? paneFocus.focused() : sideOf(e);
    paneFocus.focus(side, scroller);
    showContextMenu(e, tab().id, [
      "undo", "redo", "-", "cut", "copy", "paste", "delete", "-", "copy-left", "copy-right", "-",
      "next-diff", "prev-diff", "-", "find", "replace", "goto", "-", "show-all", "show-diffs", "show-same", "-",
      "values-le", "values-be", "layout", "-", "align-none", "align-fast", "align-complete", "-",
      "reload", "swap", "-", "open-default", "reveal",
    ]);
  };

  function setPath(i: Side, p: string) {
    void setPaths(i === 0 ? [p] : [undefined, p]);
  }
  /** Replaces the given sides (left, right) at once. */
  async function setPaths(next: (string | undefined)[]) {
    if (!(await discardOk("open another file"))) return;
    resetEditing();
    const paths = [...tab().paths];
    next.forEach((p, i) => p !== undefined && (paths[i] = p));
    updateTab(tab().id, { paths });
    if (next[0] !== undefined) lc.reset();
    if (next[1] !== undefined) rc.reset();
    void persistSession({ ...tab(), paths });
  }

  // ---- Mouse selection ----
  let dragFrom: { side: Side; off: number } | null = null;
  const onUp = () => (dragFrom = null);
  window.addEventListener("mouseup", onUp);
  onCleanup(() => window.removeEventListener("mouseup", onUp));

  function pressCell(e: MouseEvent, which: Side, slot: number, off: number, col: Caret["col"]) {
    const c = caret();
    if (e.shiftKey && c && c.side === which) {
      setAnchor((a) => a ?? c.off);
      setCaret({ ...c, off: off >= (anchor() ?? off) ? off + 1 : off, nib: 0, col, slot: undefined });
      return;
    }
    setCaret({ side: which, off, nib: 0, col, slot });
    setAnchor(null);
    dragFrom = { side: which, off };
  }

  function dragCell(e: MouseEvent, which: Side, off: number) {
    const d = dragFrom;
    if (!d || d.side !== which || !(e.buttons & LEFT_BUTTON)) return;
    const forward = off >= d.off;
    setAnchor(forward ? d.off : d.off + 1);
    setCaret((c) => c && { ...c, off: forward ? off + 1 : off, slot: undefined });
  }

  const addrText = (o: number) =>
    addrFormat() === "dec" ? o.toString().padStart(DEC_ADDR_DIGITS, "0") : o.toString(HEX_RADIX).padStart(HEX_ADDR_DIGITS, "0").toUpperCase();

  /** Class for a byte cell: gap, padding past the row, or its difference kind. */
  const KIND_CLASS: Record<number, string> = { [SAME]: "", [LEFT_ONLY]: " horph", [RIGHT_ONLY]: " horph", [DIFFERENT]: " hdiff" };
  const fillClass = (hasByte: boolean, inRow: boolean, kind: number) => {
    if (hasByte) return KIND_CLASS[kind];
    return inRow ? " hmiss" : " hpad";
  };

  const side = (which: Side, i: number) => {
    const w = width();
    const g = group();
    const [s0, s1] = rowSlots(i);
    const first = slotInfo(s0);
    const at = (info: NonNullable<ReturnType<typeof slotInfo>>) => (which ? info.r : info.l);
    const baseOf = (info: NonNullable<ReturnType<typeof slotInfo>>) => (which ? info.rBase : info.lBase);
    const base = first ? baseOf(first) : 0;
    const c = caret();
    const sel = c?.side === which ? selRange() : null;
    const cs = caretSlot();
    const cellsOf = Array.from({ length: w }, (_, k) => {
      const slot = s0 + k;
      const info = slot < s1 ? slotInfo(slot) : null;
      const off = info ? at(info) : null;
      const b = off != null ? byteAt(which, off) : undefined;
      const target = off ?? (info ? baseOf(info) : 0);
      const mine = c?.side === which && slot === cs;
      const selected = !!sel && off != null && off >= sel[0] && off < sel[1];
      const groupEnd = g > 1 && (k + 1) % g === 0 && k + 1 < w;
      const cls = (col: Caret["col"]) =>
        `hb${fillClass(off != null, !!info, info?.k ?? SAME)}${slot === cs ? " hcur" : ""}` +
        `${mine && c?.col === col ? " hcaret" : ""}${selected ? " hsel" : ""}${col === "hex" && groupEnd ? " hgrp" : ""}`;
      const events = (col: Caret["col"]) =>
        info ? { onMouseDown: (e: MouseEvent) => e.button === 0 && pressCell(e, which, slot, target, col), onMouseEnter: (e: MouseEvent) => dragCell(e, which, target) } : {};
      return {
        hex: <span class={cls("hex")} {...events("hex")}>{off != null ? hex2(b) : "  "}</span>,
        text: <span class={cls("text")} {...events("text")}>{off != null ? printable(b) : " "}</span>,
      };
    });
    return (
      <div class="hside" {...paneFocus.paneProps(which, { tabIndex: -1, target: () => scroller, preventDefault: true })}>
        <Show when={showAddr()}>
          <span class="hoff">{addrText(base)}</span>
        </Show>
        <span class="hbytes">{cellsOf.map((x) => x.hex)}</span>
        <span class="hchars">{cellsOf.map((x) => x.text)}</span>
      </div>
    );
  };

  /** Left and right offsets at the caret's slot, for the status bar and the values panel. */
  const cur = createMemo(() => (caretSlot() >= 0 ? slotInfo(caretSlot()) : null));
  const offStr = (s: Side, o: number | null) => (o == null ? "—" : `0x${o.toString(HEX_RADIX).toUpperCase()} (${hex2(byteAt(s, o))})`);

  return (
    <div class="view" ref={(el) => dropTarget(el, sideDrop({ el: () => el, folders: false, sides: SIDES, apply: (p) => void setPaths(p) }))}>
      <div class="toolbar">
        <SessionButtons tab={tab()} />
        <div class="seg">
          <Btn title="All: show all bytes" active={filter() === "all"} onClick={() => setFilter("all")}>All</Btn>
          <Btn title="Diffs: show differences only" active={filter() === "diffs"} onClick={() => setFilter("diffs")}>≠ Diffs</Btn>
          <Btn title="Same: show matching bytes only" active={filter() === "same"} onClick={() => setFilter("same")}>= Same</Btn>
        </div>
        <span class="sep" />
        <label class="tb-label">
          Bytes/row{" "}
          <select value={width()} onChange={(e) => setWidth(+e.currentTarget.value)}>
            {[...new Set([...WIDTH_PRESETS, width()])].sort((a, b) => a - b).map((w) => <option value={w}>{w}</option>)}
          </select>
        </label>
        <label class="tb-label" title="None compares byte N with byte N. Fast anchors on matching 50-byte runs. Complete also aligns the bytes between anchors.">
          Alignment{" "}
          <select value={align()} onChange={(e) => setAlign(e.currentTarget.value as HexAlign)}>
            {ALIGNS.map(([a, label]) => (
              <option value={a}>{label}</option>
            ))}
          </select>
        </label>
        <span class="sep" />
        <Btn title="Next difference" kbd={displayKeys("Ctrl+N")} onClick={() => gotoDiff(1)}>▼ Next Diff</Btn>
        <Btn title="Previous difference" kbd={displayKeys("Ctrl+P")} onClick={() => gotoDiff(-1)}>▲ Prev Diff</Btn>
        <Show when={!isEmbedded()}>
          <span class="sep" />
          <Btn title="Copy to Right: the selected bytes, or the difference at the cursor" kbd={displayKeys("Ctrl+R")} disabled={!canEditSide(1) || !hd()} onClick={() => void enqueue(() => copyToSide(1))}>Copy ⇒</Btn>
          <Btn title="Copy to Left: the selected bytes, or the difference at the cursor" kbd={displayKeys("Ctrl+L")} disabled={!canEditSide(0) || !hd()} onClick={() => void enqueue(() => copyToSide(0))}>⇐ Copy</Btn>
          <Btn title="Undo" kbd={displayKeys("Ctrl+Z")} disabled={!hist().pos} onClick={() => void enqueue(undo)}>↶ Undo</Btn>
          <Btn title="Save the changed files" kbd={displayKeys("Ctrl+S")} disabled={!anyDirty()} onClick={() => void saveAll()}>💾 Save</Btn>
        </Show>
        <span class="sep" />
        <Btn title="Swap sides" onClick={() => void swap()}>⇄ Swap</Btn>
        <Btn title="Reload files" kbd="F5" onClick={() => void reload()}>⟳ Reload</Btn>
      </div>
      <div class="paths two">
        <PathBar side={0} value={left()} title={tab().titles?.[0]} dirty={dirtySide(0)} onCommit={(p) => setPath(0, p)} info={<span class="muted small">{fmtSize(sizeOf(0))}</span>} />
        <PathBar side={1} value={right()} title={tab().titles?.[1]} dirty={dirtySide(1)} onCommit={(p) => setPath(1, p)} info={<span class="muted small">{fmtSize(sizeOf(1))}</span>} />
      </div>
      <Show when={findOpen()}>
        <HexFindBar
          query={findQuery()}
          onQuery={setFindQuery}
          replace={replaceOpen() ? replQuery() : undefined}
          onReplace={setReplQuery}
          mode={findMode()}
          onMode={setFindMode}
          matchCase={findCase()}
          onMatchCase={setFindCase}
          onFind={(dir) => void find(dir)}
          onReplaceOne={() => void enqueue(replaceOne)}
          onReplaceAll={() => void enqueue(replaceAll)}
          onClose={() => (setFindOpen(false), scroller.focus())}
          status={findStatus()}
          inputRef={(el) => (findInput = el)}
        />
      </Show>
      <Show when={diff() && "error" in diff()!}>
        <div class="banner err">{(diff() as { error: string }).error}</div>
      </Show>
      <Show when={hd() && hd()!.align !== align()}>
        <div class="banner">Files are too large to align in memory; showing a positional comparison.</div>
      </Show>
      <div
        class="hscroll"
        ref={scroller}
        tabIndex={0}
        {...paneFocus.sharedPaneProps()}
        onContextMenu={onContext}
        onKeyDown={onKeyDown}
        onScroll={(e) => vp.setScrollTop(e.currentTarget.scrollTop)}
      >
        <div style={{ height: `${rows().count * rowH()}px`, position: "relative" }}>
          <Index each={win()}>
            {(i) => (
              <div
                class="hrow"
                classList={{ hou: over(), hblock: floorIndex(rows().first, i()) >= 0 && rows().first[floorIndex(rows().first, i())] === i() && i() > 0 }}
                style={{ top: `${i() * rowH()}px`, height: `${rowH()}px` }}
              >
                {side(0, i())}
                {side(1, i())}
              </div>
            )}
          </Index>
        </div>
      </div>
      <Show when={valuesMode() !== "off"}>
        <HexValues
          little={valuesMode() === "le"}
          left={cur()?.l ?? null}
          right={cur()?.r ?? null}
          byteAt={byteAt}
          onClose={() => setHexOpt({ values: "off" })}
        />
      </Show>
      <div class="statusbar">
        <Show when={hd()} fallback={<span>{diff.loading ? "Comparing…" : ""}</span>}>
          {(d) => (
            <span>
              <Show
                when={d().counts[1] + d().counts[2] + d().counts[3] === 0}
                fallback={
                  <span class="st-diff">
                    {d().counts[3].toLocaleString()} different · {d().counts[1].toLocaleString()} left orphan · {d().counts[2].toLocaleString()} right orphan byte(s)
                  </span>
                }
              >
                <span class="st-same">Files are binary identical</span>
              </Show>
              {` · ${d().counts[0].toLocaleString()} same`}
            </span>
          )}
        </Show>
        <Show when={message()}>
          <span class="muted"> · {message()}</span>
        </Show>
        <span class="spacer" />
        <Show when={selRange()}>
          {(s) => <span class="muted">{(s()[1] - s()[0]).toLocaleString()} byte(s) selected · </span>}
        </Show>
        <Show when={cur()}>
          {(c) => (
            <span class="muted">
              {KIND_LABEL[c().k]} · L {offStr(0, c().l)} · R {offStr(1, c().r)}
            </span>
          )}
        </Show>
        <Show when={!isEmbedded() && caret()}>
          <span class="muted" title="Insert key switches between insert and overwrite"> · {insertMode() ? "INS" : "OVR"}</span>
        </Show>
      </div>
      <Show when={layoutOpen()}>
        <HexLayoutDialog
          width={width()}
          group={group()}
          addr={addrFormat()}
          showAddr={showAddr()}
          layout={over() ? "over" : "side"}
          onChange={(p) => setHexOpt(p)}
          onClose={() => setLayoutOpen(false)}
        />
      </Show>
    </div>
  );
}
