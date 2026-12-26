import { expect, test, type Page } from "@playwright/test";
import type { ReportInput } from "../../src/embedded/report";

test.beforeEach(async ({ page }) => { await page.goto("/tests/ui/viewer.html"); });

function report(page: Page, source: ReportInput["source"], details = true) {
  return page.evaluate(async ({ source, details }) => {
    const { comparisonReport } = await import("../../src/embedded/report");
    return comparisonReport({ source, labels: ["left", "right"], keys: [0], rules: "strict" }, details);
  }, { source, details });
}

test("details use original row and byte coordinates, separate headers and original pixel counts", async ({ page }) => {
  const hex = await report(page, { kind: "hex", result: { byteIdentical: false, alignment: {
    align: "complete", leftSize: 2, rightSize: 3, counts: [1, 0, 1, 1], map: [[0, 1], [2, 1], [3, 1]],
  } } });
  expect(hex).toContain("L -  R 0x1  1 right only");
  expect(hex).toContain("L 0x1  R 0x2  1 different");
  const table = await report(page, { kind: "table", result: {
    byteIdentical: false, lossy: true, rightDelimiter: "\t", rightHeader: ["Cost"],
    data: { header: ["Price"], columns: 1, delimiter: ",", left: [["50"]], right: [["50"], ["55\nUSD"]],
      rows: [{ k: "changed", l: 0, r: 1, cells: [0] }] },
  } });
  expect(table).toContain('Left header: ["Price"]\nRight header: ["Cost"]');
  expect(table).toContain('L1 ["50"]\nR2 ["55\\nUSD"]');
  expect(table).toContain("lossy");
  const side = { format: "PNG", width: 2048, height: 1, hasAlpha: true };
  const picture = await report(page, { kind: "picture", result: { byteIdentical: false, left: side, right: side,
    counts: { same: 2047, important: 1, unimportant: 0, leftOrphan: 0, rightOrphan: 0 } } });
  expect(picture).toContain("1 changed · 2047 same");
  expect(picture).toContain("2048×1");
});

test("patch summary excludes body text and oversized UTF-8 details never return a prefix", async ({ page }) => {
  const patch = { kind: "patch", result: {
    lines: ["--- a/old", "+++ b/new", "@@ -1 +1 @@", "-old", "+<b>new</b>"],
    encoding: "UTF-8", lossy: false, eol: "LF", bom: false, finalNewline: true,
  } } as const;
  const summary = await report(page, patch, false);
  expect(summary).toContain('"new"  +1 -1');
  expect(summary).not.toContain("<b>");
  expect(await report(page, patch)).toContain("+<b>new</b>");
  expect(await report(page, { ...patch, result: { ...patch.result, lines: Array(100).fill("界".repeat(2000)) } })).toBeNull();
});
