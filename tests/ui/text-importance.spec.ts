import { test, expect } from "./fixtures";
import { join } from "node:path";
import type { Page } from "@playwright/test";

/** The first comparison starts the backend, so it can take a while. */
const LOAD_TIMEOUT_MS = 15000;

const view = (page: Page) => page.locator(".tab-view:visible");

async function openText(page: Page, folders: { left: string; right: string }, name: string) {
  const spec = { kind: "text", paths: [join(folders.left, name), join(folders.right, name)] };
  await page.goto(`/tests/ui/?spec=${encodeURIComponent(JSON.stringify(spec))}`);
  await expect(view(page).locator(".trow").first()).toBeVisible({ timeout: LOAD_TIMEOUT_MS });
  await view(page).locator(".toolbar").getByRole("button", { name: "Rules" }).click();
}

const rule = (page: Page, label: string) => view(page).locator(".panel.rules").getByLabel(label, { exact: true });

test("Compare line endings turns a CRLF vs LF file pair into an important difference", async ({ page, folders }) => {
  await folders.pair("eol.txt", "one\r\ntwo\r\n", "one\ntwo\n");
  await openText(page, folders, "eol.txt");
  await expect(view(page).getByText("Files are identical")).toBeVisible();
  await rule(page, "Compare line endings").check();
  await expect(view(page).getByText("1 difference section")).toBeVisible();
  await rule(page, "Compare line endings").uncheck();
  await expect(view(page).getByText("Files are identical")).toBeVisible();
});

test("Orphan lines always important is separate from Blank lines", async ({ page, folders }) => {
  await folders.pair("orphan.txt", "a\nb\n", "a\n\nb\n");
  await openText(page, folders, "orphan.txt");
  await expect(view(page).getByText("Only unimportant differences (1 section)")).toBeVisible();
  await rule(page, "Orphan lines always important").check();
  await expect(view(page).getByText("1 difference section")).toBeVisible();
  // Blank lines stay checked: only the orphan rule changed.
  await expect(rule(page, "Blank lines")).toBeChecked();
  await rule(page, "Orphan lines always important").uncheck();
  await rule(page, "Blank lines").uncheck();
  await expect(view(page).getByText("1 difference section")).toBeVisible();
});
