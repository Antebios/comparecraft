import { test, expect } from "./fixtures";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Large enough to take a long time as a text diff (2 MiB each, above the 1 MiB hold limit). */
const BIG_BYTES = 2 << 20;
/** Leading NUL bytes so the files are detected as binary. */
const NUL_PREFIX = 16;
const LOAD_TIMEOUT_MS = 30000;

test("large binary files wait for Compare as text anyway instead of a stale verdict", async ({ page, folders }) => {
  const big = (fill: number) => Buffer.alloc(BIG_BYTES, fill).fill(0, 0, NUL_PREFIX);
  const [a, b] = [join(folders.left, "a.bin"), join(folders.right, "b.bin")];
  await writeFile(a, big(0x41));
  await writeFile(b, big(0x42));
  const spec = { kind: "text", paths: [a, b] };
  await page.goto(`/tests/ui/?spec=${encodeURIComponent(JSON.stringify(spec))}`);
  const view = page.locator(".tab-view:visible");
  await expect(view).toContainText("Binary files are not compared as text", { timeout: LOAD_TIMEOUT_MS });
  await expect(view).not.toContainText("Files are identical");
  await view.getByRole("button", { name: "Compare as text anyway" }).click();
  await expect(view).toContainText(/difference section/, { timeout: LOAD_TIMEOUT_MS });
});
