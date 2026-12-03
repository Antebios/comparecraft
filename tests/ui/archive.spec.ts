import { test, expect, type Folders } from "./fixtures";
import { mkdir, writeFile } from "node:fs/promises";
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

/** Opens a folder compare whose right side is a folder named like a zip, recording the file operations sent. */
async function openZipTarget(page: Page, folders: Folders, answer: boolean) {
  const executed: { to: string; archiveWrite?: boolean }[][] = [];
  const asked: string[] = [];
  await page.route("**/test-invoke", (route) => {
    const { cmd, args } = route.request().postDataJSON();
    // The target folder is not a real zip, so nothing exists inside it.
    if (cmd === "item_info") return route.fulfill({ json: args.paths.map(() => ({ exists: false, dir: false, size: 0, mode: 0 })) });
    if (cmd !== "execute_actions") return route.continue();
    executed.push(args.actions);
    return route.fulfill({ json: args.actions.map((a: { rel: string; op: string }) => ({ rel: a.rel, op: a.op, ok: true })) });
  });
  await page.exposeFunction("recordAsk", (text: string) => asked.push(text));
  await page.addInitScript((result) => {
    (window as Window & { __comparecraftAskResult?: boolean }).__comparecraftAskResult = result;
    window.addEventListener("comparecraft-test-ask", (e) => void (window as unknown as { recordAsk: (t: string) => void }).recordAsk((e as CustomEvent<{ text: string }>).detail.text));
  }, answer);
  const zip = join(folders.right, "pkg.zip");
  await mkdir(zip);
  await writeFile(join(folders.left, "new.txt"), "new");
  await open(page, "folder", [folders.left, zip]);
  await page.locator(".frow", { hasText: "new.txt" }).click();
  await page.keyboard.press("Control+r");
  await page.locator(".modal").getByRole("button", { name: "Start" }).click();
  return { executed, asked };
}

test("copying into a zip asks first and sends the confirmed copy", async ({ page, folders }) => {
  const { executed, asked } = await openZipTarget(page, folders, true);
  await expect.poll(() => executed.length).toBe(1);
  expect(asked.at(-1)).toContain("will change pkg.zip");
  expect(executed[0]).toEqual([expect.objectContaining({ to: join(folders.right, "pkg.zip", "new.txt"), archiveWrite: true })]);
});

test("declining the archive prompt copies nothing", async ({ page, folders }) => {
  const { executed, asked } = await openZipTarget(page, folders, false);
  await expect.poll(() => asked.length).toBe(1);
  expect(executed).toHaveLength(0);
});

test("Options › Archive Types edits and restores the masks per type", async ({ page, folders }) => {
  const saved: Record<string, string>[] = [];
  await page.route("**/test-invoke", (route) => {
    const { cmd, args } = route.request().postDataJSON();
    if (cmd !== "save_settings") return route.continue();
    saved.push(args.settings.archiveTypes);
    return route.fulfill({ json: null });
  });
  await folders.pair("a.txt", "a", "a");
  await folders.open(page);
  const openPage = async () => {
    await page.getByRole("button", { name: "Tools", exact: true }).click();
    await page.getByText("Options…", { exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Options", exact: true });
    await dialog.getByRole("button", { name: "Archive Types", exact: true }).click();
    return dialog;
  };
  const dialog = await openPage();
  await expect(dialog.getByLabel("7-Zip masks", { exact: true })).toHaveValue("*.7z");
  await dialog.getByLabel("Zip masks", { exact: true }).fill("*.zip;*.apk");
  await dialog.getByLabel("Gzip (one file) masks", { exact: true }).fill("");
  await dialog.getByRole("button", { name: "OK", exact: true }).click();
  await expect.poll(() => saved.at(-1)?.zip).toBe("*.zip;*.apk");
  expect(saved.at(-1)?.gz).toBe("");
  const again = await openPage();
  await expect(again.getByLabel("Zip masks", { exact: true })).toHaveValue("*.zip;*.apk");
  await again.getByRole("button", { name: "Restore Default Masks" }).click();
  await again.getByRole("button", { name: "OK", exact: true }).click();
  await expect.poll(() => saved.at(-1)?.zip).toBe("*.zip;*.jar;*.war;*.ear");
  expect(saved.at(-1)?.gz).toBe("*.gz");
});
