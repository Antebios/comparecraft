import { render } from "solid-js/web";
import { createSignal, Show } from "solid-js";
import { HexComparisonView, PatchViewer, PictureComparisonView, TableComparisonView, TextComparisonView, type DiffResult, type TextViewport, type TableResult } from "../../src/embedded";

const lines = Array.from({ length: 2000 }, (_, i) => `Line ${i + 1}`);
const diff: DiffResult = {
  rows: lines.map((_, i) => ({ l: i, r: i, k: "same" })),
  hunks: [{ start: 0, end: 1, important: true }, { start: 1999, end: 2000, important: false }],
  sameLines: 1998, important: 1, unimportant: 1, identical: false,
};
diff.rows[0] = { l: 0, r: 0, h: 0, k: "changed", ls: [[3, 6]], rs: [[3, 6]] };
diff.rows[1999] = { l: 1999, r: 1999, h: 1, k: "unimportant" };
const left = { label: "Before", lines: ["🦀 old", ...lines.slice(1, -1), "Last change"] };
const right = { label: "After", lines: ["🦀 new", ...lines.slice(1, -1), "LAST CHANGE"] };
const [saved, setSaved] = createSignal<TextViewport>();
const [keys, setKeys] = createSignal([0]);
const table: TableResult = {
  columns: 2, delimiter: ",", header: ["ID", "Price"],
  left: lines.map((_, i) => [`id${i}`, "50"]),
  right: lines.map((_, i) => [`id${i}`, "50"]),
  rows: lines.map((_, i) => ({ k: "same", l: i, r: i })),
};
table.right[1] = ["id0", "55"];
table.right[0] = ["id1", "50"];
table.rows[0] = { k: "changed", l: 0, r: 1, cells: [1] };
table.rows[1].r = 0;
table.left.push(["extra", "multi\nline"]);
table.rows.push({ k: "left", l: 2000 });
let capture: () => TextViewport;
const png = document.createElement("canvas").toDataURL();
render(() => <>
  {["First", "Second"].map(name => (
  <section aria-label={`${name} comparison`} style={{ height: "300px" }}>
    <TextComparisonView diff={diff} left={left} right={right}
      onReady={read => { if (name === "First") capture = read; }} />
  </section>
  ))}
  <button onClick={() => setSaved(capture())}>Restore in new view</button>
  <Show when={saved()} keyed>{position => (
    <section aria-label="Restored comparison" style={{ height: "300px" }}>
      <TextComparisonView diff={diff} left={left} right={right} initialViewport={position} />
    </section>
  )}</Show>
  <section aria-label="Hex comparison" style={{ height: "300px" }}>
    <HexComparisonView
      left={{ label: "Left bytes", bytes: new Uint8Array(8195).fill(90, 8194) }}
      right={{ label: "Right bytes", bytes: new Uint8Array(8195).fill(255, 2, 3) }}
      alignment={{ leftSize: 8195, rightSize: 8195, align: "complete",
        counts: [8194, 1, 1, 0], map: [[0, 2], [2, 1], [0, 8192], [1, 1]] }}
    />
  </section>
  <section aria-label="Table comparison" style={{ height: "300px" }}>
    <TableComparisonView data={table} leftLabel="Before CSV" rightLabel="After TSV"
      rightHeader={["ID", "Cost"]} rightDelimiter={"\t"} keys={keys()} onKeysChange={setKeys} />
  </section>
  <section aria-label="Patch viewer" style={{ height: "260px" }}>
    <PatchViewer label="changes.diff" lines={[
      "--- a/one.txt", "+++ b/one.txt", "@@ -1 +1 @@", "--- literal", "+++ literal",
      ...Array.from({ length: 30 }, () => "metadata"),
      "diff --git a/removed.txt b/removed.txt", "--- a/removed.txt", "+++ /dev/null", "@@ -1 +0,0 @@", "-<img src=x>",
    ]} />
  </section>
  <section aria-label="Picture comparison" style={{ height: "320px" }}>
    <PictureComparisonView leftLabel="a.png" rightLabel="b.png" result={{
      left: { width: 2048, height: 1024, format: "PNG", hasAlpha: true },
      right: { width: 2047, height: 1024, format: "PNG", hasAlpha: true },
      counts: { same: 2096127, important: 1, unimportant: 0, leftOrphan: 1024, rightOrphan: 0 },
      scaled: true, previews: [png, png, png],
    }} />
  </section>
</>, document.getElementById("root")!);
