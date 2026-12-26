import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type JSX } from "solid-js";
import { floorIndex, hexRows, hexSide, layoutOf } from "./hex";
import type { HexComparisonProps, RowKind, TableComparisonProps, TextComparisonProps, ViewportProps } from "./model";
import { COL_W, TableCells, tableCounts } from "./table";
import { createViewport, Highlighted } from "./text";
import "./viewer.css";

export { PatchViewer } from "./patch";
export { comparisonReport, type ReportInput } from "./report";
export { SessionList, WorkbenchTabs, comparisonTitle } from "./workbench";
export { PictureComparisonView, type PictureComparisonProps } from "./picture";
export type { DiffResult, HexAlignment, HexComparisonProps, TableComparisonProps, TableResult, TableRow, TextComparisonProps, TextSide, TextViewport } from "./model";

const rowHeight = 24;
const markers: Record<RowKind, string> = {
  same: "", changed: "≠", unimportant: "≈", left: "−", right: "+",
};

interface AlignedProps extends ViewportProps {
  left: { label: string; description?: string };
  right: { label: string; description?: string };
  count: number;
  changes: readonly { start: number; column?: number }[];
  summary: string;
  unchanged: string;
  renderHeader?: (side: "left" | "right") => JSX.Element;
  renderRow: (side: "left" | "right", row: number, current: () => number, select: (index: number) => void) => JSX.Element;
}

function AlignedComparison(props: AlignedProps) {
  let left!: HTMLDivElement;
  let right!: HTMLDivElement;
  const viewport = createViewport(() => left, () => rowHeight);
  const [current, setCurrent] = createSignal(-1);
  const range = createMemo(() => viewport.range(props.count), undefined, {
    equals: (a, b) => a?.start === b.start && a.end === b.end,
  });
  const visible = createMemo(() => {
    const { start, end } = range();
    return Array.from({ length: end - start }, (_, i) => start + i);
  });

  function scroll(top: number) {
    if (left.scrollTop !== top) left.scrollTop = top;
    if (right.scrollTop !== top) right.scrollTop = top;
    viewport.setScrollTop(left.scrollTop);
  }

  function jump(index: number) {
    const hunk = props.changes[index];
    if (!hunk) return;
    setCurrent(index);
    scroll(Math.max(0, hunk.start - 3) * rowHeight);
    if (hunk.column !== undefined) {
      for (const pane of [left, right]) {
        const cell = pane.querySelectorAll<HTMLElement>(".cc-table-header button")[hunk.column];
        if (!cell) continue;
        if (cell.offsetLeft < pane.scrollLeft || cell.offsetLeft + cell.offsetWidth > pane.scrollLeft + pane.clientWidth) {
          pane.scrollLeft = cell.offsetLeft;
        }
      }
    }
  }

  createEffect(on(() => props.changes, () => {
    const saved = props.initialViewport;
    if (saved && (saved.difference === -1 || props.changes[saved.difference])) {
      setCurrent(saved.difference);
      // A newly attached WebKit view can have no scroll range until its first visible layout.
      const restore = () => {
        scroll(saved.top);
        left.scrollLeft = saved.left;
        right.scrollLeft = saved.right;
      };
      restore();
      const frame = requestAnimationFrame(restore);
      onCleanup(() => cancelAnimationFrame(frame));
    } else if (props.changes.length) jump(0);
    else {
      setCurrent(-1);
      scroll(0);
    }
    props.onReady?.(() => ({
      difference: current(),
      top: Math.max(0, Math.round(left.scrollTop)),
      left: Math.max(0, Math.round(left.scrollLeft)),
      right: Math.max(0, Math.round(right.scrollLeft)),
    }));
  }));

  const Pane = (p: { side: "left" | "right" }) => {
    const isLeft = p.side === "left";
    const side = () => props[p.side];
    return (
      <div class="cc-text-pane">
        <div class="cc-text-label" title={side().label}>{side().label}</div>
        <div class="cc-text-meta">{side().description}</div>
        <div class="cc-text-scroll" tabIndex={0} role="region" aria-label={side().label}
          ref={el => { if (isLeft) left = el; else right = el; }}
          onScroll={event => scroll(event.currentTarget.scrollTop)}>
          {props.renderHeader?.(p.side)}
          <div style={{ height: `${props.count * rowHeight}px`, "padding-top": `${range().start * rowHeight}px` }}>
            <For each={visible()}>{index => <>{props.renderRow(p.side, index, current, setCurrent)}</>}</For>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div class="cc-text-view" style={{ "--cc-row-height": `${rowHeight}px` }}>
      <div class="cc-text-tools">
        <button type="button" aria-disabled={current() <= 0} onClick={() => jump(current() - 1)}>Previous difference</button>
        <button type="button" aria-disabled={current() + 1 >= props.changes.length} onClick={() => jump(current() + 1)}>Next difference</button>
        <span role="status">
          {current() < 0 ? props.unchanged : `Difference ${current() + 1} of ${props.changes.length}`}
          {" · "}{props.summary}
        </span>
      </div>
      <div class="cc-text-panes">
        <Pane side="left" />
        <Pane side="right" />
      </div>
    </div>
  );
}

/** Read-only surfaces take snapshots, never a filesystem or IPC handle. */
export function TextComparisonView(props: TextComparisonProps) {
  const renderRow: AlignedProps["renderRow"] = (side, index, current, select) => {
    const row = props.diff.rows[index];
    const line = side === "left" ? row.l : row.r;
    return (
      <div class="cc-text-row" data-row={index} data-kind={row.k}
        classList={{ "cc-current": row.h === current() }}
        onClick={() => { if (row.h !== undefined) select(row.h); }}>
        <span class="cc-number">{line === undefined ? "" : line + 1} {markers[row.k]}</span>
        <Show when={line !== undefined}>
          <Highlighted text={props[side].lines[line!]} spans={side === "left" ? row.ls : row.rs} cls="cc-highlight" />
        </Show>
      </div>
    );
  };
  return <AlignedComparison {...props} count={props.diff.rows.length} changes={props.diff.hunks}
    renderRow={renderRow} unchanged="No line differences"
    summary={`${props.diff.important} important · ${props.diff.unimportant} unimportant`} />;
}

export function HexComparisonView(props: HexComparisonProps) {
  const width = 8;
  const layout = createMemo(() => layoutOf(props.alignment));
  const rows = createMemo(() => hexRows(layout(), width, "all"));
  const changes = createMemo(() => {
    const { blocks, first } = rows();
    return blocks.flatMap((block, i) => block.diff ? [{ start: first[i], slot: block.slot }] : []);
  });
  const renderRow: AlignedProps["renderRow"] = (side, index, current, select) => {
    const block = rows().blocks[floorIndex(rows().first, index)];
    const selected = () => block.diff && changes()[current()]?.slot === block.slot;
    const pick = () => {
      if (block.diff) select(changes().findIndex(change => change.slot === block.slot));
    };
    return (
      <div class="cc-text-row cc-hex-row" classList={{ "cc-current": selected() }} data-row={index}>
        {hexSide(layout(), rows(), side === "left" ? 0 : 1, index, width, offset => props[side].bytes[offset], -1, pick)}
      </div>
    );
  };
  const label = (side: "left" | "right") => ({
    label: props[side].label, description: `${props[side].bytes.length.toLocaleString()} bytes · Offset / Hex / ASCII`,
  });
  const counts = () => props.alignment.counts;
  return <AlignedComparison left={label("left")} right={label("right")} initialViewport={props.initialViewport}
    onReady={props.onReady} count={rows().count} changes={changes()} renderRow={renderRow} unchanged="No byte differences"
    summary={`${counts()[3]} changed · ${counts()[1]} left only · ${counts()[2]} right only · ${counts()[0]} same`} />;
}

export function TableComparisonView(props: TableComparisonProps) {
  const columns = createMemo(() => Array.from({ length: props.data.columns }, (_, i) => i));
  const counts = createMemo(() => tableCounts(props.data.rows));
  const changes = createMemo(() => props.data.rows.flatMap((row, i) =>
    row.k === "same" ? [] : [{ start: i, column: row.cells?.[0] }]));
  const differs = (c: number) => props.data.header[c] !== props.rightHeader[c];
  const toggleKey = (c: number) => props.onKeysChange(props.keys.includes(c)
    ? props.keys.filter(key => key !== c)
    : [...props.keys, c].sort((a, b) => a - b));
  const header = (side: "left" | "right") => (
    <div class="cc-table-header">
      <span class="cc-number">#</span>
      <For each={columns()}>{c => {
        const name = () => (side === "left" ? props.data.header : props.rightHeader)[c] || `Col ${c + 1}`;
        return (
          <button type="button" classList={{ "cc-header-change": differs(c) }}
            style={{ width: `${COL_W}px` }} aria-label={`Key column ${c + 1}: ${name()}`}
            aria-pressed={props.keys.includes(c)} onClick={() => toggleKey(c)}
            title={`${name()} · Toggle key column ${c + 1}${differs(c) ? " · Headers differ" : ""}`}>
            {props.keys.includes(c) ? "Key · " : ""}{name()}
          </button>
        );
      }}</For>
    </div>
  );
  const renderRow: AlignedProps["renderRow"] = (side, index, current, select) => {
    const row = props.data.rows[index];
    const source = side === "left" ? row.l : row.r;
    return (
      <div class="cc-text-row cc-table-row" data-row={index} data-kind={row.k}
        classList={{ "cc-current": changes()[current()]?.start === index }}
        onClick={() => { if (row.k !== "same") select(changes().findIndex(change => change.start === index)); }}>
        <span class="cc-number">{source === undefined ? "" : source + 1} {markers[row.k]}</span>
        <TableCells columns={columns()} row={row} keys={props.keys} singleLine
          cells={source === undefined ? undefined : props.data[side][source]} />
      </div>
    );
  };
  const label = (label: string, rows: number, delimiter: string) => ({
    label, description: `${rows.toLocaleString()} rows · ${delimiter === "\t" ? "Tab" : `Delimiter: ${delimiter}`}`,
  });
  const summary = () => {
    const c = counts();
    return `${columns().some(differs) ? "Headers differ · " : ""}${c.changed} changed · ${c.unimportant} minor · ${c.left} left only · ${c.right} right only · ${c.same} same`;
  };
  return <AlignedComparison left={label(props.leftLabel, props.data.left.length, props.data.delimiter)}
    right={label(props.rightLabel, props.data.right.length, props.rightDelimiter)}
    initialViewport={props.initialViewport} onReady={props.onReady} count={props.data.rows.length}
    changes={changes()} renderHeader={header} renderRow={renderRow} unchanged="No row differences" summary={summary()} />;
}
