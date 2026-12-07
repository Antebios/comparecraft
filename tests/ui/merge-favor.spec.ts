import { test, expect } from "./fixtures";
import { join } from "node:path";
import type { Page } from "@playwright/test";

/** The first comparison starts the backend, so it can take a while. */
const LOAD_TIMEOUT_MS = 15000;

const output = (page: Page) => page.locator(".tab-view:visible .mbottom");

async function editMenu(page: Page, item: string) {
  await page.locator(".menu-title", { hasText: "Edit" }).click();
  await page.getByRole("menuitemcheckbox", { name: item, exact: true }).click();
}

test("Favor Left/Right Changes resolve conflicts, starting from -favorright", async ({ page, folders }) => {
  await folders.pair("m.txt", "a\nX\nc\n", "a\nY\nc\n");
  await folders.pair("base.txt", "a\nb\nc\n", "");
  const paths = [join(folders.left, "m.txt"), join(folders.right, "m.txt"), join(folders.left, "base.txt")];
  await page.goto(`/tests/ui/?spec=${encodeURIComponent(JSON.stringify({ kind: "merge", paths, favor: "right" }))}`);
  await expect(output(page).locator(".orow").first()).toBeVisible({ timeout: LOAD_TIMEOUT_MS });

  // Opened with -favorright: the conflict already takes the right side.
  await expect(output(page)).toContainText("Y");
  await expect(output(page)).not.toContainText("<<<<<<<");

  // Turning it off brings the conflict markers back.
  await editMenu(page, "Favor Right Changes");
  await expect(output(page)).toContainText("<<<<<<< left");

  await editMenu(page, "Favor Left Changes");
  await expect(output(page)).toContainText("X");
  await expect(output(page)).not.toContainText("Y");
  await expect(output(page)).not.toContainText("<<<<<<<");
});
