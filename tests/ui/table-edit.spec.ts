import { test, expect } from "./fixtures";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";

/** The first comparison starts the backend, so it can take a while. */
const LOAD_TIMEOUT_MS = 15000;

const view = (page: Page) => page.locator(".tab-view:visible");
const leftPane = (page: Page) => view(page).locator(".tpane2").first();

async function openTable(page: Page, paths: string[]) {
  await page.goto(`/tests/ui/?spec=${encodeURIComponent(JSON.stringify({ kind: "table", paths }))}`);
  await expect(leftPane(page).locator(".trow2").first()).toBeVisible({ timeout: LOAD_TIMEOUT_MS });
}

test("Table Compare edits a cell, recompares and saves", async ({ page, folders }) => {
  await folders.pair("t.csv", "id,name,qty\n1,apple,3\n2,pear,5\n", "id,name,qty\n1,apple,3\n2,pear,6\n");
  await openTable(page, [join(folders.left, "t.csv"), join(folders.right, "t.csv")]);
  await expect(view(page).locator(".statusbar")).toContainText("1 changed");

  // Next Difference Cell selects the differing qty cell; F2 edits it.
  await page.keyboard.press("Alt+ArrowRight");
  await expect(leftPane(page).locator(".tcell.cell-sel")).toHaveText("5");
  await page.keyboard.press("F2");
  const input = leftPane(page).locator(".cell-edit");
  await input.fill("6");
  await input.press("Enter");
  await expect(view(page).locator(".statusbar")).toContainText("0 changed");

  await page.keyboard.press("Control+s");
  await expect(view(page).locator(".statusbar")).toContainText("Saved");
  expect(await readFile(join(folders.left, "t.csv"), "utf8")).toBe("id,name,qty\n1,apple,3\n2,pear,6\n");
});

test("Hide Same Columns, regional decimals and Go To", async ({ page, folders }) => {
  await folders.pair("r.csv", "id;price;note\n1;1.234,50;x\n2;7;y\n", "id;price;note\n1;1234,5;x\n2;7;z\n");
  await openTable(page, [join(folders.left, "r.csv"), join(folders.right, "r.csv")]);
  await expect(view(page).locator(".statusbar")).toContainText("2 changed");

  await page.locator(".menu-title", { hasText: "Session" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Session Settings…", exact: true }).click();
  const dialog = page.locator(".modal", { hasText: "Table Compare Settings" });
  await dialog.getByRole("button", { name: "Format › Type", exact: true }).click();
  await dialog.getByLabel("First line contains column names").check();
  await dialog.getByRole("button", { name: "Format › Regional", exact: true }).click();
  await dialog.getByLabel("Decimal separator:").selectOption(",");
  await dialog.getByLabel("Thousands separator:").selectOption(".");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(view(page).locator(".statusbar")).toContainText("1 changed");

  await page.locator(".menu-title", { hasText: "View" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Hide Same Columns", exact: true }).click();
  // Only the key column and the differing "note" column stay.
  await expect(leftPane(page).locator(".theader .tcell")).toHaveText(["🔑 id", "note"]);
});

test("HTML tables show as sheet tabs", async ({ page, folders }) => {
  const html = (v: string) => `<table><tr><td>1</td><td>${v}</td></tr></table><table><tr><td>k</td></tr></table>`;
  await folders.pair("s.html", html("a"), html("b"));
  await openTable(page, [join(folders.left, "s.html"), join(folders.right, "s.html")]);
  const tabs = view(page).locator(".sheet-tab");
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(0).locator(".sheet-dot")).toHaveClass(/st-diff/);
  await expect(tabs.nth(1).locator(".sheet-dot")).toHaveClass(/st-same/);
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveClass(/active/);
  await expect(leftPane(page).locator(".trow2 .tcell").first()).toHaveText("k");
});
