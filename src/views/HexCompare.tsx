import { createMemo, createResource, createSignal, Index, onCleanup, onMount, Show } from "solid-js";
import { api, errText, fmtSize, type HexAlign, type HexAlignment } from "../api";
import { Btn, editorRowHeight, PathBar, useViewport } from "../components/common";
import { promptText } from "../components/Prompt";
import { displayKeys, registerCommands } from "../commands";
import { showContextMenu } from "../components/ContextMenu";
import { externalCommands, sideOf } from "../components/external";
import { SessionButtons } from "../components/SessionTools";
import { persistSession, reportComparison, updateTab, type Tab } from "../store";
import { hexStatus } from "../comparisonStatus";
import { hexInfo } from "../components/InfoDialog";
import { sessionCommands } from "./sessionMenu";
import { dropTarget, sideDrop } from "../fileDrop";
import { alignedSlot, floorIndex, hex2, hexRows, hexSide, layoutOf } from "../embedded/hex";

const PAGE = 64 * 1024;

/** Lazily reads 64 KB pages of a file and caches them. */
function pageCache(path: () => string) {
  const pages = new Map<number, Uint8Array>();
  const pending = new Set<number>();
  const [version, setVersion] = createSignal(0);
  let gen = 0;
  let cachedPath = "";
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
      const g = gen;
      api
        .readBytes(path(), p * PAGE, PAGE)
        .then((b) => g === gen && pages.set(p, b))
        .catch(() => g === gen && pages.set(p, new Uint8Array()))
        .finally(() => {
          if (g === gen) pending.delete(p);
          setVersion((v) => v + 1);
        });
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

const KIND_LABEL = ["Same", "Left orphan", "Right orphan", "Different"];

export default function HexCompare(props: { tab: Tab; active: boolean }) {
  const tab = () => props.tab;
  const left = () => tab().paths[0] ?? "";
  const right = () => tab().paths[1] ?? "";
  const [width, setWidth] = createSignal(16);
  const [filter, setFilter] = createSignal<"all" | "diffs" | "same">("all");
  const [cursor, setCursor] = createSignal(-1);
  const [ctxSide, setCtxSide] = createSignal<0 | 1>(0);
  const hexOpts = () => (tab().options.hex as { align?: HexAlign } | undefined) ?? {};
  const align = (): HexAlign => hexOpts().align ?? "complete";
  const setAlign = (a: HexAlign) => {
    const options = { ...tab().options, hex: { ...hexOpts(), align: a } };
    updateTab(tab().id, { options });
    void persistSession({ ...tab(), options });
  };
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
  const hd = () => {
    const d = diff();
    return d && !("error" in d) ? d : null;
  };
  const layout = createMemo(() => (hd() ? layoutOf(hd()!) : null));

  let scroller!: HTMLDivElement;
  const vp = useViewport(() => scroller);

  onMount(() => {
    if (left() && right()) void persistSession(tab());
  });

  const rows = createMemo(() => hexRows(layout(), width(), filter()));
  const slotInfo = (slot: number) => alignedSlot(layout(), slot);

  const rowOfSlot = (slot: number) => {
    const R = rows();
    let lo = 0;
    let hi = R.blocks.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      const b = R.blocks[m];
      if (slot < b.slot) hi = m - 1;
      else if (slot >= b.end) lo = m + 1;
      else return R.first[m] + Math.floor((slot - b.slot) / width());
    }
    return -1;
  };

  const win = createMemo(() => {
    const { start, end } = vp.range(rows().count);
    const out: number[] = [];
    for (let i = start; i < end; i++) out.push(i);
    return out;
  });

  function reveal(slot: number) {
    setCursor(slot);
    const row = rowOfSlot(slot);
    if (row >= 0) scroller.scrollTop = Math.max(0, row * editorRowHeight() - vp.height() / 3);
  }

  function gotoDiff(dir: 1 | -1) {
    const bl = layout()?.blocks.filter((b) => b.diff) ?? [];
    if (!bl.length) return;
    const cur = cursor();
    const b = dir > 0 ? bl.find((x) => x.slot > cur) : [...bl].reverse().find((x) => x.end <= cur || (x.slot < cur && cur < x.end));
    if (b) reveal(b.slot);
  }

  async function goToOffset() {
    const info = cursor() >= 0 ? slotInfo(cursor()) : null;
    const v = await promptText("Go To", "Left file offset (decimal, or hex with 0x prefix):", info?.l != null ? `0x${info.l.toString(16)}` : "");
    if (v == null || !v.trim()) return;
    const off = Number(v.trim());
    const L = layout();
    if (!Number.isFinite(off) || off < 0 || !L) return;
    const o = Math.min(Math.floor(off), Math.max(0, (hd()?.leftSize ?? 1) - 1));
    // Last entry that holds left bytes at or before o.
    let e = floorIndex(L.lOff, o);
    while (e > 0 && L.kind[e] === 2) e--;
    if (e < 0) return;
    setFilter("all");
    reveal(L.kind[e] === 2 ? L.slot[e] : L.slot[e] + Math.min(o - L.lOff[e], (L.slot[e + 1] ?? L.slots) - L.slot[e] - 1));
  }

  const reload = () => (lc.reset(), rc.reset(), refetch());
  const swap = () => {
    updateTab(tab().id, { paths: [right(), left()], titles: [tab().titles?.[1] ?? null, tab().titles?.[0] ?? null] });
  };
  const filterCmd = (f: "all" | "diffs" | "same", label: string) => ({
    id: `show-${f}`, menu: "View" as const, group: "filter", label, checked: () => filter() === f, run: () => setFilter(f),
  });
  const ALIGNS: [HexAlign, string][] = [
    ["none", "None"],
    ["fast", "Fast"],
    ["complete", "Complete"],
  ];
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
    { id: "recompare", menu: "Session", group: "files", label: "Recompare", keys: "Ctrl+F5", run: () => void refetch() },
    { id: "next-diff", menu: "Search", group: "diff", label: "Next Difference", keys: "Ctrl+N", altKeys: ["Alt+Down"], run: () => gotoDiff(1) },
    { id: "prev-diff", menu: "Search", group: "diff", label: "Previous Difference", keys: "Ctrl+P", altKeys: ["Alt+Up"], run: () => gotoDiff(-1) },
    { id: "goto", menu: "Search", group: "go", label: "Go To Offset…", keys: "Ctrl+G", run: goToOffset },
    filterCmd("all", "Show All"),
    filterCmd("diffs", "Show Differences"),
    filterCmd("same", "Show Same"),
    ...[8, 16, 32].map((w) => ({ id: `width-${w}`, menu: "View" as const, group: "width", label: `${w} Bytes per Line`, checked: () => width() === w, run: () => setWidth(w) })),
    ...ALIGNS.map(([a, label]) => ({ id: `align-${a}`, menu: "View" as const, group: "align", label: `Alignment: ${label}`, checked: () => align() === a, run: () => setAlign(a) })),
    ...externalCommands(() => tab().paths[ctxSide()] || undefined),
  ]);
  const onContext = (e: MouseEvent) => {
    setCtxSide(sideOf(e));
    showContextMenu(e, tab().id, ["next-diff", "prev-diff", "-", "goto", "-", "show-all", "show-diffs", "show-same", "-", "width-8", "width-16", "width-32", "-", "align-none", "align-fast", "align-complete", "-", "reload", "swap", "-", "open-default", "reveal"]);
  };

  function setPath(i: 0 | 1, p: string) {
    setPaths(i === 0 ? [p] : [undefined, p]);
  }
  /** Replaces the given sides (left, right) at once. */
  function setPaths(next: (string | undefined)[]) {
    const paths = [...tab().paths];
    next.forEach((p, i) => p !== undefined && (paths[i] = p));
    updateTab(tab().id, { paths });
    if (next[0] !== undefined) lc.reset();
    if (next[1] !== undefined) rc.reset();
    void persistSession({ ...tab(), paths });
  }

  const side = (which: 0 | 1, i: number) =>
    hexSide(layout(), rows(), which, i, width(), which === 0 ? lc.get : rc.get, cursor(), setCursor);

  const cur = createMemo(() => (cursor() >= 0 ? slotInfo(cursor()) : null));
  const offStr = (o: number | null, get: (o: number) => number | undefined) =>
    o == null ? "—" : `0x${o.toString(16).toUpperCase()} (${hex2(get(o))})`;

  return (
    <div class="view" ref={(el) => dropTarget(el, sideDrop({ el: () => el, folders: false, sides: 2, apply: setPaths }))}>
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
            <option value="8">8</option>
            <option value="16">16</option>
            <option value="32">32</option>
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
        <span class="sep" />
        <Btn title="Swap sides" onClick={swap}>⇄ Swap</Btn>
        <Btn title="Reload files" kbd="F5" onClick={reload}>⟳ Reload</Btn>
      </div>
      <div class="paths two">
        <PathBar side={0} value={left()} title={tab().titles?.[0]} onCommit={(p) => setPath(0, p)} info={<span class="muted small">{fmtSize(hd()?.leftSize)}</span>} />
        <PathBar side={1} value={right()} title={tab().titles?.[1]} onCommit={(p) => setPath(1, p)} info={<span class="muted small">{fmtSize(hd()?.rightSize)}</span>} />
      </div>
      <Show when={diff() && "error" in diff()!}>
        <div class="banner err">{(diff() as { error: string }).error}</div>
      </Show>
      <Show when={hd() && hd()!.align !== align()}>
        <div class="banner">Files are too large to align in memory; showing a positional comparison.</div>
      </Show>
      <div class="hscroll" ref={scroller} onContextMenu={onContext} onScroll={(e) => vp.setScrollTop(e.currentTarget.scrollTop)}>
        <div style={{ height: `${rows().count * editorRowHeight()}px`, position: "relative" }}>
          <Index each={win()}>
            {(i) => (
              <div class="hrow" classList={{ hblock: floorIndex(rows().first, i()) >= 0 && rows().first[floorIndex(rows().first, i())] === i() && i() > 0 }} style={{ top: `${i() * editorRowHeight()}px` }}>
                {side(0, i())}
                {side(1, i())}
              </div>
            )}
          </Index>
        </div>
      </div>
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
        <span class="spacer" />
        <Show when={cur()}>
          {(c) => (
            <span class="muted">
              {KIND_LABEL[c().k]} · L {offStr(c().l, lc.get)} · R {offStr(c().r, rc.get)}
            </span>
          )}
        </Show>
      </div>
    </div>
  );
}
