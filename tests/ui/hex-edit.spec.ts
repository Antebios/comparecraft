import { test, expect, type Folders } from "./fixtures";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";

const LOAD_TIMEOUT_MS = 15000;
// Byte positions in the first row.
const FIRST = 0;
const SECOND = 1;
const THIRD = 2;
const FOURTH = 3;
const ADDRESS_X = 5;
const LINE_BYTES = 10;
const GROUP_GAPS = 2;

const view = (page: Page) => page.locator(".tab-view:visible");
const scroller = (page: Page) => view(page).locator(".hscroll");
const side = (page: Page, s: 0 | 1, row = FIRST) => scroller(page).locator(".hrow").nth(row).locator(".hside").nth(s);
/** Cells of one side (0 left, 1 right) in every row; each run of same or different bytes starts a new row. */
const cells = (page: Page, s: 0 | 1, column: "hbytes" | "hchars") => scroller(page).locator(`.hrow > .hside:nth-child(${s + 1}) .${column} .hb`);
/** Hex cell of byte `i` of a file. */
const cell = (page: Page, s: 0 | 1, i: number) => cells(page, s, "hbytes").and(page.locator(":not(.hpad):not(.hmiss)")).nth(i);
const charCell = (page: Page, s: 0 | 1, i: number) => cells(page, s, "hchars").and(page.locator(":not(.hpad):not(.hmiss)")).nth(i);
const status = (page: Page) => view(page).locator(".statusbar");
const hex = (s: string) => Buffer.from(s, "hex");
const fileHex = async (path: string) => (await readFile(path)).toString("hex");

async function openHex(page: Page, folders: Folders, name: string, left: Buffer, right: Buffer) {
  await folders.pair(name, left, right);
  const paths = [join(folders.left, name), join(folders.right, name)];
  await page.goto(`/tests/ui/?spec=${encodeURIComponent(JSON.stringify({ kind: "hex", paths }))}`);
  await expect(scroller(page).locator(".hrow").first()).toBeVisible({ timeout: LOAD_TIMEOUT_MS });
  return paths;
}

async function menuCommand(page: Page, label: string) {
  await scroller(page).click({ button: "right", position: { x: ADDRESS_X, y: ADDRESS_X } });
  await page.locator(".ctx-menu").getByText(label, { exact: true }).click();
}

test("typing hex digits overwrites bytes, undo restores them and Save writes the file", async ({ page, folders }) => {
  const [left] = await openHex(page, folders, "edit.bin", hex("00010203"), hex("00010203"));
  await expect(status(page)).toContainText("Files are binary identical");

  await cell(page, 0, SECOND).click();
  await page.keyboard.type("ab");
  await expect(cell(page, 0, SECOND)).toHaveText("AB");
  await expect(cell(page, 0, SECOND)).toContainClass("hdiff");
  await expect(status(page)).toContainText("1 different");
  await expect(view(page).locator(".pathbar").first()).toContainClass("dirty");

  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect(cell(page, 0, SECOND)).toHaveText("01");
  await page.keyboard.press("Control+y");
  await page.keyboard.press("Control+y");
  await expect(cell(page, 0, SECOND)).toHaveText("AB");

  await page.keyboard.press("Control+s");
  await expect(status(page)).toContainText("Saved");
  expect(await fileHex(left)).toBe("00ab0203");
});

test("insert mode adds bytes, the alignment shows them as orphans, and Backspace removes them", async ({ page, folders }) => {
  const [left] = await openHex(page, folders, "insert.bin", hex("102030"), hex("102030"));
  await cell(page, 0, SECOND).click();
  await page.keyboard.press("Insert");
  await expect(status(page)).toContainText("INS");
  await page.keyboard.type("ff");
  await expect(status(page)).toContainText("1 left orphan");
  await expect(cell(page, 0, SECOND)).toHaveText("FF");
  await expect(cell(page, 0, SECOND)).toContainClass("horph");
  await expect(cells(page, 1, "hbytes").and(page.locator(".hmiss"))).toHaveCount(1);

  await page.keyboard.press("Backspace");
  await expect(status(page)).toContainText("Files are binary identical");
  await page.keyboard.press("Control+s");
  await expect(status(page)).toContainText("Saved");
  expect(await fileHex(left)).toBe("102030");
});

test("the text column types characters", async ({ page, folders }) => {
  const [, right] = await openHex(page, folders, "chars.bin", Buffer.from("abcd"), Buffer.from("abcd"));
  await charCell(page, 1, FIRST).click();
  await page.keyboard.type("XY");
  await expect(charCell(page, 1, FIRST)).toHaveText("X");
  await expect(cell(page, 1, SECOND)).toHaveText("59");
  await page.keyboard.press("Control+s");
  await expect(status(page)).toContainText("Saved");
  expect((await readFile(right)).toString()).toBe("XYcd");
});

test("Copy to Right copies the difference at the cursor", async ({ page, folders }) => {
  const [, right] = await openHex(page, folders, "copy.bin", hex("0001020304"), hex("0009090304"));
  await cell(page, 0, SECOND).click();
  await page.keyboard.press("Control+r");
  await expect(status(page)).toContainText("Files are binary identical");
  await page.keyboard.press("Control+s");
  await expect(status(page)).toContainText("Saved");
  expect(await fileHex(right)).toBe("0001020304");
});

test("selection copies as hex and pastes over bytes", async ({ page, folders }) => {
  const [left] = await openHex(page, folders, "paste.bin", hex("01020304"), hex("01020304"));
  await cell(page, 1, FIRST).click();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(status(page)).toContainText("2 byte(s) selected");
  await page.keyboard.press("Control+c");
  await expect.poll(() => page.evaluate(() => (window as unknown as { clipboardText?: string }).clipboardText)).toBe("01 02");

  await cell(page, 0, THIRD).click();
  await page.keyboard.press("Control+v");
  await expect(cell(page, 0, THIRD)).toHaveText("01");
  await expect(cell(page, 0, FOURTH)).toHaveText("02");
  await page.keyboard.press("Control+s");
  await expect(status(page)).toContainText("Saved");
  expect(await fileHex(left)).toBe("01020102");
});

test("Find locates hex bytes and text, and Replace All rewrites matches", async ({ page, folders }) => {
  const text = "xxHELLOxxhelloxx";
  const [left] = await openHex(page, folders, "find.bin", Buffer.from(text), Buffer.from(text));
  await cell(page, 0, FIRST).click();
  await page.keyboard.press("Control+f");
  const bar = view(page).locator(".hfindbar");
  const query = bar.locator(".find-input").first();
  await expect(bar).toBeVisible();
  await query.fill("48 45");
  await query.press("Enter");
  await expect(status(page)).toContainText("2 byte(s) selected");
  await expect(status(page)).toContainText("L 0x4 (4C)");

  await bar.locator("select").selectOption("text");
  await query.fill("hello");
  await query.press("Enter");
  await expect(status(page)).toContainText("5 byte(s) selected");
  await expect(status(page)).toContainText("L 0xE (78)");

  await page.keyboard.press("Control+h");
  await bar.locator(".replace-input").fill("bye");
  await bar.getByRole("button", { name: "Replace All" }).click();
  await expect(bar).toContainText("Replaced 2 occurrence(s)");
  await page.keyboard.press("Control+s");
  await expect(status(page)).toContainText("Saved");
  expect((await readFile(left)).toString()).toBe("xxbyexxbyexx");
});

test("endian values show the bytes at the cursor", async ({ page, folders }) => {
  await openHex(page, folders, "values.bin", hex("0102000000000000"), hex("ffff0000"));
  await cell(page, 0, FIRST).click();
  await menuCommand(page, "Little Endian Values");
  const values = view(page).locator(".hvalues");
  await expect(values).toBeVisible();
  const row = (type: string) => values.locator("tr").filter({ has: page.getByRole("cell", { name: type, exact: true }) });
  const leftValue = (type: string) => row(type).locator("td").nth(SECOND);
  const rightValue = (type: string) => row(type).locator("td").nth(THIRD);
  await expect(leftValue("UInt16")).toHaveText("513");
  await expect(rightValue("Int16")).toHaveText("-1");
  await expect(rightValue("Int64")).toHaveText("—");

  await menuCommand(page, "Big Endian Values");
  await expect(leftValue("UInt16")).toHaveText("258");
  await cell(page, 0, THIRD).click();
  await expect(leftValue("UInt32")).toHaveText("0");
});

test("Layout switches to over-under, groups bytes and shows decimal addresses", async ({ page, folders }) => {
  const bytes = hex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f2021222324252627");
  await openHex(page, folders, "layout.bin", bytes, bytes);
  await menuCommand(page, "Layout…");
  const dialog = page.locator(".modal");
  await dialog.getByLabel("Over-under").check();
  await dialog.getByLabel("Bytes per group").selectOption("4");
  await dialog.getByLabel("Address format").selectOption("dec");
  await dialog.getByLabel("Bytes per line").fill(String(LINE_BYTES));
  await dialog.getByLabel("Bytes per line").press("Tab");
  await dialog.getByRole("button", { name: "Close" }).click();

  const second = scroller(page).locator(".hrow").nth(SECOND);
  await expect(second).toContainClass("hou");
  await expect(side(page, 0, SECOND).locator(".hoff")).toHaveText("0000000010");
  await expect(side(page, 0, SECOND).locator(".hbytes .hb")).toHaveCount(LINE_BYTES);
  await expect(side(page, 0, SECOND).locator(".hbytes .hb.hgrp")).toHaveCount(GROUP_GAPS);
});

test("Next Difference and editing commands are in the context menu", async ({ page, folders }) => {
  await openHex(page, folders, "menu.bin", hex("0001"), hex("0002"));
  await scroller(page).click({ button: "right", position: { x: ADDRESS_X, y: ADDRESS_X } });
  const menu = page.locator(".ctx-menu");
  const labels = ["Next Difference", "Previous Difference", "Copy to Right", "Undo", "Find…", "Replace…", "Layout…"];
  await Promise.all(labels.map((label) => expect(menu.getByText(label, { exact: true })).toBeVisible()));
});

test("Replace replaces the found match and moves to the next one", async ({ page, folders }) => {
  const [, right] = await openHex(page, folders, "replace.bin", hex("aabbccaabb"), hex("aabbccaabb"));
  await cell(page, 1, FIRST).click();
  await page.keyboard.press("Control+h");
  const bar = view(page).locator(".hfindbar");
  await bar.locator(".find-input").first().fill("aabb");
  await bar.locator(".replace-input").fill("11");
  const replace = bar.getByRole("button", { name: "Replace", exact: true });
  // The first click finds a match, each later one replaces the selected match and finds the next.
  await replace.click();
  await expect(status(page)).toContainText("2 byte(s) selected");
  await replace.click();
  await expect(status(page)).toContainText("1 left orphan");
  await replace.click();
  await expect(status(page)).toContainText("2 left orphan");
  await page.keyboard.press("Control+s");
  await expect(status(page)).toContainText("Saved");
  expect(await fileHex(right)).toBe("11cc11");
});
