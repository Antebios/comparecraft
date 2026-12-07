import { test, expect } from "./fixtures";
import { join } from "node:path";

test("Swap exchanges the sides even when the tab has no titles", async ({ page, folders }) => {
  await folders.pair("swap.txt", "left only\nsame\n", "right only\nsame\n");
  const spec = { kind: "text", paths: [join(folders.left, "swap.txt"), join(folders.right, "swap.txt")] };
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  await page.goto(`/tests/ui/?spec=${encodeURIComponent(JSON.stringify(spec))}`);
  const panes = page.locator(".tab-view:visible .tpane");
  await expect(panes.first().locator(".trow").first()).toBeVisible({ timeout: 15000 });
  const firstLine = (side: number) => panes.nth(side).locator(".trow .tx").first().textContent();

  await page.getByRole("button", { name: "⇄ Swap", exact: true }).click();
  await expect.poll(() => firstLine(0)).toBe("right only");
  await expect.poll(() => firstLine(1)).toBe("left only");
  expect(pageErrors).toEqual([]);
});
