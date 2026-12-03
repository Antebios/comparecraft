import { test, expect } from "./fixtures";
import { join } from "node:path";
import type { Page } from "@playwright/test";

/** The first comparison starts the backend, so it can take a while. */
const LOAD_TIMEOUT_MS = 15000;

const view = (page: Page) => page.locator(".tab-view:visible");

async function toggleIgnoreSame(page: Page) {
  await page.locator(".menu-title", { hasText: "View" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Ignore Same Changes", exact: true }).click();
}

test("Ignore Same Changes shows a change made on both sides as unchanged", async ({ page, folders }) => {
  // Both sides changed "b" to "X" (a same change); only the left changed "d".
  await folders.pair("m.txt", "a\nX\nc\nD\n", "a\nX\nc\nd\n");
  await folders.pair("base.txt", "a\nb\nc\nd\n", "");
  const paths = [join(folders.left, "m.txt"), join(folders.right, "m.txt"), join(folders.left, "base.txt")];
  await page.goto(`/tests/ui/?spec=${encodeURIComponent(JSON.stringify({ kind: "merge", paths }))}`);
  const top = view(page).locator(".mtop");
  await expect(top.locator(".mrow").first()).toBeVisible({ timeout: LOAD_TIMEOUT_MS });
  await expect(top.locator(".mrow.ck-both")).toHaveCount(1);

  await toggleIgnoreSame(page);
  await expect(top.locator(".mrow.ck-both")).toHaveCount(0);
  await expect(top.locator(".mrow.ck-left")).toHaveCount(1);
  await expect(view(page).locator(".statusbar")).toContainText("1 same on both sides, hidden");
  // Navigation skips the hidden change: the first difference is the left-only one.
  await page.keyboard.press("Control+n");
  await expect(top.locator(".mrow.sel.ck-left").first()).toBeVisible();
  // The output is unchanged: the same change is still merged.
  await expect(view(page).locator(".mbottom")).toContainText("X");

  await toggleIgnoreSame(page);
  await expect(top.locator(".mrow.ck-both")).toHaveCount(1);
});
