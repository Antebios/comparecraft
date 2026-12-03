import { test, expect, type Folders } from "./fixtures";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Page } from "@playwright/test";

const LOAD_TIMEOUT_MS = 15000;
/** A zip holding docs/readme.txt and data.bin (bytes 00 01 02 03 FF). */
const SAMPLE_ZIP = resolve("tests/fixtures/archive/sample.zip");
/** A gzipped tar holding docs/readme.txt. */
const SAMPLE_TAR_GZ = resolve("tests/fixtures/archive/sample.tar.gz");
/** A 7z and a RAR 5 archive, each holding docs/readme.txt ("Hello from the 7z" / "the rar"). */
const SOLID_SAMPLES = [
  { kind: "7z", file: resolve("tests/fixtures/archive/sample.7z") },
  { kind: "rar", file: resolve("tests/fixtures/archive/sample.rar") },
] as const;
const view = (page: Page) => page.locator(".tab-view:visible");
const open = (page: Page, kind: string, paths: string[]) => page.goto(`/tests/ui/?spec=${encodeURIComponent(JSON.stringify({ kind, paths }))}`);

test("a text file inside a zip opens read-only in Text Compare", async ({ page, folders }) => {
  const other = join(folders.right, "readme.txt");
  await writeFile(other, "Hello from the zip\nchanged line\n");
  await open(page, "text", [`${SAMPLE_ZIP}/docs/readme.txt`, other]);
  await expect(view(page).locator(".trow").first()).toContainText("Hello from the zip", { timeout: LOAD_TIMEOUT_MS });
  await expect(view(page).locator(".trow", { hasText: "second line" })).toBeVisible();
  const leftBar = view(page).locator(".pathbar").first();
  await expect(leftBar.getByTitle("Read-only")).toBeVisible();
  await expect(view(page).locator(".pathbar").nth(1).getByTitle("Read-only")).toHaveCount(0);
});

test("a file inside a tar.gz opens read-only in Text Compare", async ({ page, folders }) => {
  const other = join(folders.right, "readme.txt");
  await writeFile(other, "Hello from the tar\nchanged line\n");
  await open(page, "text", [`${SAMPLE_TAR_GZ}/docs/readme.txt`, other]);
  await expect(view(page).locator(".trow", { hasText: "second line" })).toBeVisible({ timeout: LOAD_TIMEOUT_MS });
  await expect(view(page).locator(".pathbar").first().getByTitle("Read-only")).toBeVisible();
});

SOLID_SAMPLES.forEach(({ kind, file }) => {
  test(`a file inside a ${kind} opens read-only in Text Compare`, async ({ page, folders }) => {
    const other = join(folders.right, "readme.txt");
    await writeFile(other, `Hello from the ${kind}\nchanged line\n`);
    await open(page, "text", [`${file}/docs/readme.txt`, other]);
    await expect(view(page).locator(".trow", { hasText: "second line" })).toBeVisible({ timeout: LOAD_TIMEOUT_MS });
    await expect(view(page).locator(".pathbar").first().getByTitle("Read-only")).toBeVisible();
  });
});

test("a binary file inside a zip opens in Hex Compare", async ({ page, folders }) => {
  const other = join(folders.right, "data.bin");
  await writeFile(other, Buffer.from("00010203", "hex"));
  await open(page, "hex", [`${SAMPLE_ZIP}/data.bin`, other]);
  // The engine aligns the unpacked member (the test host reads bytes itself, so cells aren't checked here).
  await expect(view(page).locator(".statusbar")).toContainText("1 left orphan", { timeout: LOAD_TIMEOUT_MS });
  await expect(view(page).locator(".statusbar")).toContainText("4 same");
});

async function openFolderCapturing(page: Page, folders: Folders) {
  const options: Record<string, unknown>[] = [];
  await page.route("**/test-invoke", (route) => {
    const { cmd, args } = route.request().postDataJSON();
    if (cmd === "compare_folders") options.push(args.options);
    return route.continue();
  });
  await folders.pair("a.txt", "a", "a");
  await folders.open(page);
  return options;
}

test("Handle archives: As folders sends the expand option to the folder comparison", async ({ page, folders }) => {
  const options = await openFolderCapturing(page, folders);
  await expect.poll(() => options.length).toBeGreaterThan(0);
  expect(options.at(-1)?.expandArchives ?? false).toBe(false);
  await page.getByRole("button", { name: "Session", exact: true }).click();
  await page.getByText("Session Settings…", { exact: true }).click();
  await page.locator(".modal").getByText("Handling", { exact: true }).click();
  const select = page.locator(".modal").getByLabel("Handle archives:");
  await expect(select).toHaveValue("files");
  await select.selectOption("folders");
  await page.locator(".modal").getByRole("button", { name: "OK", exact: true }).click();
  await expect.poll(() => options.at(-1)?.expandArchives).toBe(true);
});
