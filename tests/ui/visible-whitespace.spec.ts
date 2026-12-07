import { test, expect } from "./fixtures";
import { join } from "node:path";
import type { Page } from "@playwright/test";

/** The first comparison starts the backend, so it can take a while. */
const LOAD_TIMEOUT_MS = 15000;

const view = (page: Page) => page.locator(".tab-view:visible");
const pane = (page: Page, side: number) => view(page).locator(".tpane").nth(side);
const wsButton = (page: Page) => view(page).locator(".toolbar").getByRole("button", { name: "· Whitespace", exact: true });

test("Visible Whitespace marks spaces, tabs and each file's line endings without changing the text", async ({ page, folders }) => {
  await folders.pair("ws.txt", "a b\tc\r\nlast", "a b\tc\nlast\n");
  const paths = [join(folders.left, "ws.txt"), join(folders.right, "ws.txt")];
  await page.goto(`/tests/ui/?spec=${encodeURIComponent(JSON.stringify({ kind: "text", paths }))}`);
  await expect(pane(page, 0).locator(".trow").first()).toBeVisible({ timeout: LOAD_TIMEOUT_MS });
  await expect(view(page).locator(".ws-sp")).toHaveCount(0);

  await wsButton(page).click();
  const first = pane(page, 0).locator(".trow").first();
  await expect(first.locator(".ws-sp")).toHaveCount(1);
  await expect(first.locator(".ws-tab")).toHaveCount(1);
  // The markers are drawn by CSS: the line's text is still exactly what the file holds.
  await expect(first.locator(".tx")).toHaveText("a b\tc");
  expect(await first.locator(".ws-sp").evaluate((el) => getComputedStyle(el, "::before").content)).toBe('"·"');
  expect(await first.locator(".ws-tab").evaluate((el) => getComputedStyle(el, "::before").content)).toBe('"→"');

  // Each side shows its own line ending; the left file's last line has no line break.
  await expect(first.locator(".ws-eol")).toHaveAttribute("data-eol", "CRLF");
  await expect(pane(page, 1).locator(".trow").first().locator(".ws-eol")).toHaveAttribute("data-eol", "LF");
  await expect(pane(page, 0).locator(".trow").nth(1).locator(".ws-eol")).toHaveCount(0);
  await expect(pane(page, 1).locator(".trow").nth(1).locator(".ws-eol")).toHaveAttribute("data-eol", "LF");

  await page.locator(".menu-title", { hasText: "View" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Visible Whitespace", exact: true }).click();
  await expect(view(page).locator(".ws-sp")).toHaveCount(0);
  await expect(view(page).locator(".ws-eol")).toHaveCount(0);
});

test("a wrapped line shows its line ending once, at the end of its last visual line", async ({ page, folders }) => {
  const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
  await folders.pair("wrapws.txt", `${long}\nshort\n`, `${long}\nshort\n`);
  await page.setViewportSize({ width: 900, height: 700 });
  const paths = [join(folders.left, "wrapws.txt"), join(folders.right, "wrapws.txt")];
  await page.goto(`/tests/ui/?spec=${encodeURIComponent(JSON.stringify({ kind: "text", paths }))}`);
  await expect(pane(page, 0).locator(".trow").first()).toBeVisible({ timeout: LOAD_TIMEOUT_MS });
  if (!(await pane(page, 0).evaluate((el) => el.classList.contains("wrapped")))) await view(page).getByRole("button", { name: "↵ Wrap" }).click();
  await wsButton(page).click();
  const first = pane(page, 0).locator(".trow").first();
  const segs = first.locator(".seg");
  expect(await segs.count()).toBeGreaterThan(1);
  await expect(first.locator(".ws-eol")).toHaveCount(1);
  await expect(segs.last().locator(".ws-eol")).toHaveAttribute("data-eol", "LF");
  await expect(first.locator(".tx")).toHaveText(long);
});
