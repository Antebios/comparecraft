import { For } from "solid-js";
import type { RowKind, TableRow } from "./model";

export const COL_W = 140;

export function tableCounts(rows: TableRow[]) {
  const counts: Record<RowKind, number> = { same: 0, changed: 0, unimportant: 0, left: 0, right: 0 };
  for (const row of rows) counts[row.k]++;
  return counts;
}

export function TableCells(props: {
  columns: number[];
  row?: TableRow;
  cells?: string[];
  keys: readonly number[];
  unimportant?: number[];
  singleLine?: boolean;
}) {
  return (
    <For each={props.columns}>{c => {
      const value = () => props.cells?.[c] ?? "";
      const changed = () => props.row?.cells?.includes(c) ?? false;
      const minor = () => changed() && !!props.row?.minor?.includes(c);
      return (
        <span class="tcell" style={{ width: `${COL_W}px` }} title={value()}
          classList={{ tchanged: changed() && !minor(), tminor: minor(), tkey: props.keys.includes(c),
            tunimpcol: !!props.unimportant?.includes(c), filler: !props.cells }}>
          {props.singleLine ? value().replace(/\r\n?|\n/g, " ↵ ") : value()}
        </span>
      );
    }}</For>
  );
}
