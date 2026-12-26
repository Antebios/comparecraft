import { layoutOf } from "./hex";
import type { DiffResult, HexAlignment, PixResult, TableResult } from "./model";
import { parsePatch } from "./patch";
import { pictureLabel } from "./picture";
import { tableCounts } from "./table";

export const reportCaptions = {
  text: "Text Compare Report",
  hex: "Hex Compare Report",
  table: "Table Compare Report",
  picture: "Picture Compare Report",
  patch: "Patch Report",
  folder: "Folder Compare Report",
  files: "File Compare Report",
};

interface TextData {
  lines: readonly string[];
  encoding: string;
  eol: string;
  lossy: boolean;
  bom: boolean;
  finalNewline: boolean;
}

type Pair<T> = T & { byteIdentical: boolean };
type ReportSource =
  | { kind: "text"; result: Pair<{ left: TextData; right: TextData; diff: DiffResult }> }
  | { kind: "hex"; result: Pair<{ alignment: HexAlignment }> }
  | { kind: "table"; result: Pair<{ data: TableResult; rightHeader: string[]; rightDelimiter: string; lossy: boolean }> }
  | { kind: "picture"; result: Pair<Pick<PixResult, "left" | "right" | "counts">> }
  | { kind: "patch"; result: TextData };

export interface ReportInput {
  source: ReportSource;
  labels: readonly string[];
  rules: string;
  keys: readonly number[];
}

const maxBytes = 512 * 1024;

/** Format an existing comparison, not a new read. A partial report must never be exportable. */
export function comparisonReport(input: ReportInput, details: boolean): string | null {
  const { source, labels } = input;
  const lines: string[] = [];
  let length = 0;
  const add = (line: string) => {
    length += line.length + 1;
    if (length <= maxBytes) lines.push(line);
  };
  const quoted = (value: string) => JSON.stringify(value);
  const metadata = (side: TextData) =>
    `${side.encoding}${side.bom ? " BOM" : ""}, ${side.eol}, ${side.finalNewline ? "final newline" : "no final newline"}${side.lossy ? ", lossy decoding" : ""}`;
  add(`CompareCraft · ${reportCaptions[source.kind]} · ${details ? "Details" : "Summary"}`);
  labels.forEach((label, i) => add(`${labels.length === 1 ? "File" : i ? "Right" : "Left"}: ${quoted(label)}`));
  if (source.kind !== "patch") add(source.result.byteIdentical ? "Byte-identical files." : "File bytes differ.");
  switch (source.kind) {
    case "text": {
      const { left, right, diff } = source.result;
      add(`Rules: ${input.rules} · ${diff.important} important · ${diff.unimportant} unimportant · ${diff.sameLines} same lines`);
      add(`Left: ${metadata(left)}\nRight: ${metadata(right)}`);
      if (details) {
        for (const { l, r, k } of diff.rows) {
          if (k === "same") continue;
          add(`\n${k}`);
          if (l != null) add(`L${l + 1} ${quoted(left.lines[l])}`);
          if (r != null) add(`R${r + 1} ${quoted(right.lines[r])}`);
        }
      }
      break;
    }
    case "hex": {
      const { alignment } = source.result;
      const [same, left, right, changed] = alignment.counts;
      add(`Alignment: ${alignment.align} · ${same} equal bytes · ${changed} different · ${left} left only · ${right} right only`);
      if (details) {
        const layout = layoutOf(alignment);
        add("\nChanged byte runs (zero-based offsets)");
        for (const [i, [kind, count]] of alignment.map.entries()) {
          if (!kind) continue;
          const l = kind === 2 ? "-" : `0x${layout.lOff[i].toString(16)}`;
          const r = kind === 1 ? "-" : `0x${layout.rOff[i].toString(16)}`;
          add(`L ${l}  R ${r}  ${count} ${["", "left only", "right only", "different"][kind]}`);
        }
      }
      break;
    }
    case "table": {
      const { data, rightDelimiter, rightHeader, lossy } = source.result;
      const counts = tableCounts(data.rows);
      add(`${counts.same} same rows · ${counts.changed} changed · ${counts.unimportant} unimportant · ${counts.left} left only · ${counts.right} right only`);
      add(`Delimiters: ${quoted(data.delimiter)} / ${quoted(rightDelimiter)} · Keys: ${input.keys.map(i => i + 1).join(", ") || "content"}`);
      if (lossy) add("Warning: lossy decoding.");
      if (details) {
        add(`Left header: ${JSON.stringify(data.header)}\nRight header: ${JSON.stringify(rightHeader)}`);
        for (const { k, l, r, cells } of data.rows) {
          if (k === "same") continue;
          add(`\n${k}${cells?.length ? ` columns ${cells.map(c => c + 1).join(", ")}` : ""}`);
          if (l != null) add(`L${l + 1} ${JSON.stringify(data.left[l])}`);
          if (r != null) add(`R${r + 1} ${JSON.stringify(data.right[r])}`);
        }
      }
      break;
    }
    case "picture": {
      const { counts, left, right } = source.result;
      add(`Original pixels: ${counts.important} changed · ${counts.same} same · ${counts.leftOrphan} left only · ${counts.rightOrphan} right only`);
      if (details) add(`Left: ${pictureLabel(left)}\nRight: ${pictureLabel(right)}\nFirst frame, zero tolerance. No images embedded.`);
      break;
    }
    case "patch": {
      const { files } = parsePatch(source.result.lines);
      add(`${files.length} patch files · ${metadata(source.result)}`);
      for (const file of files) add(`${quoted(file.name)}  +${file.added} -${file.removed}`);
      if (details) {
        add("\nPatch lines");
        source.result.lines.forEach((line, index) => add(`${index + 1} ${quoted(line)}`));
      }
      break;
    }
  }
  if (length > maxBytes) return null;
  const report = `${lines.join("\n")}\n`;
  return new TextEncoder().encode(report).length > maxBytes ? null : report;
}
