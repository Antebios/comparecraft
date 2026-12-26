import type { HexAlignment } from "./model";

export const hex2 = (b: number | undefined) => (b === undefined ? "  " : b.toString(16).padStart(2, "0").toUpperCase());
const printable = (b: number | undefined) => (b === undefined ? " " : b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : "·");

/** Index of the last element whose key is <= v (keys ascending). */
export function floorIndex(keys: number[], v: number): number {
  let lo = 0;
  let hi = keys.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (keys[m] <= v) {
      ans = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return ans;
}

/** Precomputed geometry of an aligned map. */
interface Layout {
  slot: number[];
  lOff: number[];
  rOff: number[];
  kind: number[];
  blocks: { slot: number; end: number; diff: boolean }[];
  slots: number;
}

export function layoutOf(h: HexAlignment): Layout {
  const L: Layout = { slot: [], lOff: [], rOff: [], kind: [], blocks: [], slots: 0 };
  let s = 0;
  let l = 0;
  let r = 0;
  for (const [k, n] of h.map) {
    L.slot.push(s);
    L.lOff.push(l);
    L.rOff.push(r);
    L.kind.push(k);
    const diff = k !== 0;
    const last = L.blocks[L.blocks.length - 1];
    if (last && last.diff === diff) last.end = s + n;
    else L.blocks.push({ slot: s, end: s + n, diff });
    s += n;
    if (k !== 2) l += n;
    if (k !== 1) r += n;
  }
  L.slots = s;
  return L;
}

export function hexRows(layout: Layout | null, width: number, filter: "all" | "diffs" | "same") {
  const blocks: Layout["blocks"] = [];
  const first: number[] = [];
  let count = 0;
  for (const b of layout?.blocks ?? []) {
    if ((filter === "diffs" && !b.diff) || (filter === "same" && b.diff)) continue;
    blocks.push(b);
    first.push(count);
    count += Math.ceil((b.end - b.slot) / width);
  }
  return { blocks, first, count };
}

/** Offsets advance independently; a missing byte only consumes a display slot. */
export function alignedSlot(L: Layout | null, slot: number) {
  if (!L) return null;
  const e = floorIndex(L.slot, slot);
  if (e < 0 || slot >= L.slots) return null;
  const d = slot - L.slot[e];
  const k = L.kind[e];
  return { k, l: k === 2 ? null : L.lOff[e] + d, r: k === 1 ? null : L.rOff[e] + d,
    lBase: L.lOff[e] + (k === 2 ? 0 : d), rBase: L.rOff[e] + (k === 1 ? 0 : d) };
}

export function hexSide(
  layout: Layout | null, rows: ReturnType<typeof hexRows>, which: 0 | 1, row: number, width: number,
  get: (offset: number) => number | undefined, cursor: number, select: (slot: number) => void,
) {
  const block = floorIndex(rows.first, row);
  if (block < 0) return null;
  const b = rows.blocks[block];
  const start = b.slot + (row - rows.first[block]) * width;
  const first = alignedSlot(layout, start);
  const base = first ? (which === 0 ? first.lBase : first.rBase) : 0;
  const cells = [];
  const chars = [];
  for (let k = 0; k < width; k++) {
    const slot = start + k;
    const info = slot < b.end ? alignedSlot(layout, slot) : null;
    const off = info ? (which === 0 ? info.l : info.r) : null;
    const byte = off != null ? get(off) : undefined;
    const kind = info?.k ?? 0;
    const cls = `hb${off == null ? (info ? " hmiss" : " hpad") : kind === 3 ? " hdiff" : kind !== 0 ? " horph" : ""}${slot === cursor ? " hcur" : ""}`;
    cells.push(<span class={cls} onMouseDown={() => info && select(slot)}>{hex2(byte)}</span>);
    chars.push(<span class={cls}>{printable(byte)}</span>);
  }
  return (
    <div class="hside">
      <span class="hoff">{base.toString(16).padStart(8, "0").toUpperCase()}</span>
      <span class="hbytes">{cells}</span>
      <span class="hchars">{chars}</span>
    </div>
  );
}
