import { test, expect } from "./fixtures";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";

const leftPane = (page: Page) => page.locator(".tab-view:visible .tpane").nth(0);
const editor = (page: Page) => page.locator(".tab-view:visible .line-edit");
const texts = (pane: Locator) => pane.locator(".trow .tx").allTextContents();

async function open(page: Page, folders: { left: string; right: string; pair: (n: string, l: string, r: string) => Promise<void> }, extra: Record<string, unknown> = {}) {
  await folders.pair("edit.txt", "one\ntwo\nthree\nfour\n", "ONE\nTWO\nTHREE\nfour\n");
  const path = (dir: string) => join(dir, "edit.txt");
  const spec = { kind: "text", paths: [path(folders.left), path(folders.right)], ...extra };
  await page.goto(`/tests/ui/?spec=${encodeURIComponent(JSON.stringify(spec))}`);
  await expect(page.locator(".tab-view:visible .trow").first()).toBeVisible({ timeout: 15000 });
}

/** Clicks a row's line number, which selects the line without editing it. */
const clickLineNumber = (pane: Locator, row: number) => pane.locator(".trow").nth(row).locator(".ln").click();

/** Clicks inside the text of a row at a horizontal pixel offset from its first character. */
async function clickText(page: Page, pane: Locator, row: number, x: number) {
  const tx = pane.locator(".trow").nth(row).locator(".tx");
  const box = await tx.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.click(box!.x + x, box!.y + box!.height / 2);
}

test("one click on a line places the cursor at the click point", async ({ page, folders }) => {
  await open(page, folders);
  await clickText(page, leftPane(page), 0, 1);
  await expect(editor(page)).toHaveValue("one");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("X");
  await expect(editor(page)).toHaveValue("Xone");
  await page.keyboard.press("Enter");
  await expect(editor(page)).toHaveCount(0);
  await expect.poll(() => texts(leftPane(page))).toEqual(["Xone", "two", "three", "four"]);
});

test("clicking another line moves the cursor there and keeps the first edit", async ({ page, folders }) => {
  await open(page, folders);
  await clickText(page, leftPane(page), 0, 1);
  await page.keyboard.type("X");
  await clickText(page, leftPane(page), 2, 1);
  await expect(editor(page)).toHaveValue("three");
  await page.keyboard.press("Escape");
  await expect(editor(page)).toHaveCount(0);
  await expect.poll(() => texts(leftPane(page))).toEqual(["Xone", "two", "three", "four"]);
});

test("clicking inside the open editor keeps what was typed", async ({ page, folders }) => {
  await open(page, folders);
  await clickText(page, leftPane(page), 0, 1);
  await page.keyboard.type("X");
  const box = await editor(page).boundingBox();
  await page.mouse.click(box!.x + 2, box!.y + box!.height / 2);
  await expect(editor(page)).toHaveValue("Xone");
  await page.keyboard.press("Enter");
  await expect.poll(() => texts(leftPane(page))).toEqual(["Xone", "two", "three", "four"]);
});

test("clicking a line number selects the line without editing it", async ({ page, folders }) => {
  await open(page, folders);
  await clickLineNumber(leftPane(page), 1);
  await expect(editor(page)).toHaveCount(0);
  await expect(leftPane(page).locator(".trow").nth(1)).toHaveClass(/kb-target/);
});

test("Up and Down in the editor keep the line and edit the neighbouring one", async ({ page, folders }) => {
  await open(page, folders);
  await clickText(page, leftPane(page), 0, 1);
  await page.keyboard.type("X");
  await page.keyboard.press("ArrowDown");
  await expect(editor(page)).toHaveValue("two");
  await page.keyboard.type("Y");
  await expect(editor(page)).toHaveValue("tYwo");
  await page.keyboard.press("ArrowUp");
  await expect(editor(page)).toHaveValue("Xone");
  await page.keyboard.press("Escape");
  await expect.poll(() => texts(leftPane(page))).toEqual(["Xone", "tYwo", "three", "four"]);
});

test("typing after keyboard navigation appends at the end of the caret line", async ({ page, folders }) => {
  await open(page, folders);
  await clickLineNumber(leftPane(page), 0);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.type("Z");
  await expect(editor(page)).toHaveValue("twoZ");
  await page.keyboard.press("Enter");
  await expect.poll(() => texts(leftPane(page))).toEqual(["one", "twoZ", "three", "four"]);
});

test("dragging across a line's text selects instead of editing", async ({ page, folders }) => {
  await open(page, folders);
  const box = await leftPane(page).locator(".trow").nth(0).locator(".tx").boundingBox();
  await page.mouse.move(box!.x + 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + 20, box!.y + box!.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(editor(page)).toHaveCount(0);
  await expect(leftPane(page).locator(".gbtn", { hasText: "▶" })).toHaveAttribute("title", /^Copy selection to right/);
});

test("double-click still edits and typing without a selection does nothing", async ({ page, folders }) => {
  await open(page, folders);
  await page.keyboard.type("x");
  await expect(editor(page)).toHaveCount(0);
  await leftPane(page).locator(".trow").nth(1).locator(".tx").dblclick();
  await expect(editor(page)).toHaveValue("two");
  await page.keyboard.press("Escape");
  await expect.poll(() => texts(leftPane(page))).toEqual(["one", "two", "three", "four"]);
});

test("typing on a focused toolbar control keeps its native keyboard behavior", async ({ page, folders }) => {
  await open(page, folders);
  await clickLineNumber(leftPane(page), 0);
  const wrap = page.getByRole("button", { name: "Wrap" });
  const wasOn = ((await wrap.getAttribute("class")) ?? "").includes("active");
  await wrap.focus();
  await page.keyboard.press("Space");
  await expect(editor(page)).toHaveCount(0);
  if (wasOn) await expect(wrap).not.toHaveClass(/active/);
  else await expect(wrap).toHaveClass(/active/);
});

test("a read-only side neither edits on typing nor on a click", async ({ page, folders }) => {
  await open(page, folders, { readOnly: [true, false] });
  await clickText(page, leftPane(page), 0, 5);
  await page.keyboard.type("X");
  await clickText(page, leftPane(page), 0, 25);
  await expect(editor(page)).toHaveCount(0);
  await expect.poll(() => texts(leftPane(page))).toEqual(["one", "two", "three", "four"]);
});
test("the unwrapped pane width tracks line length after edits and undo", async ({ page, folders }) => {
  await folders.pair("width.txt", "short\na much longer line\nshort\n", "x\nshort\nx\n");
  await page.goto(`/tests/ui/?spec=${encodeURIComponent(JSON.stringify({ kind: "text", paths: [join(folders.left, "width.txt"), join(folders.right, "width.txt")] }))}`);
  await expect(page.locator(".tab-view:visible .trow").first()).toBeVisible({ timeout: 15000 });
  // Word wrap is on by default; the pane only sizes to its longest line when it is off.
  if (await leftPane(page).evaluate((el) => el.classList.contains("wrapped"))) await page.getByRole("button", { name: "Wrap" }).click();
  await expect(leftPane(page)).not.toHaveClass(/wrapped/);
  const inner = leftPane(page).locator(".tpane-inner");
  const width = () => inner.evaluate((el) => Number.parseFloat(el.style.width.match(/[\d.]+/)?.[0] ?? "0"));
  const initial = await width();

  // Shorten the longest line: the pane must shrink.
  await leftPane(page).locator(".trow").nth(1).locator(".tx").dblclick();
  await editor(page).fill("tiny");
  await editor(page).press("Enter");
  await expect.poll(width).toBeLessThan(initial);

  // Lengthen a short line past the old maximum: the pane must grow again.
  await leftPane(page).locator(".trow").nth(0).locator(".tx").dblclick();
  await editor(page).fill("an even longer line than before");
  await editor(page).press("Enter");
  await expect.poll(width).toBeGreaterThan(initial);

  // Undo restores the pre-edit text and its width.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(width).toBeLessThan(initial);
});

/** Retypes the first left line as "ONE" (matching the right side) without closing the editor. */
async function retypeFirstLine(page: Page) {
  await clickText(page, leftPane(page), 0, 1);
  await page.keyboard.press("End");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type("ONE");
}

test("the diff follows the text while a line is being edited", async ({ page, folders }) => {
  await open(page, folders);
  const row = leftPane(page).locator(".trow").nth(0);
  await expect(row).not.toHaveClass(/k-same/);
  await retypeFirstLine(page);
  // Still editing, the line already compares equal to the right side.
  await expect(row).toHaveClass(/k-same/);
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).toHaveValue("ONE");
  await page.keyboard.type("!");
  await expect(editor(page)).toHaveValue("ONE!");
  await expect(row).not.toHaveClass(/k-same/);
  await page.keyboard.press("Enter");
  await expect.poll(() => texts(leftPane(page))).toEqual(["ONE!", "two", "three", "four"]);
});

test("Escape reverts a live-previewed edit, and one Undo reverts a kept one", async ({ page, folders }) => {
  await open(page, folders);
  const row = leftPane(page).locator(".trow").nth(0);
  await retypeFirstLine(page);
  await expect(row).toHaveClass(/k-same/);
  await page.keyboard.press("Escape");
  await expect(editor(page)).toHaveCount(0);
  await expect.poll(() => texts(leftPane(page))).toEqual(["one", "two", "three", "four"]);
  await expect(row).not.toHaveClass(/k-same/);

  await retypeFirstLine(page);
  await expect(row).toHaveClass(/k-same/);
  await page.keyboard.press("Enter");
  await expect.poll(() => texts(leftPane(page))).toEqual(["ONE", "two", "three", "four"]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => texts(leftPane(page))).toEqual(["one", "two", "three", "four"]);
});

test("the editor keeps its text and cursor when the edited line moves to another row", async ({ page, folders }) => {
  await folders.pair("shift.txt", "alpha\nbeta\n", "beta\n");
  const spec = { kind: "text", paths: [join(folders.left, "shift.txt"), join(folders.right, "shift.txt")] };
  await page.goto(`/tests/ui/?spec=${encodeURIComponent(JSON.stringify(spec))}`);
  const rows = leftPane(page).locator(".trow");
  await expect(rows).toHaveCount(2, { timeout: 15000 });
  // "beta" pairs with the right side's line; changing it lets the alignment pick another pairing.
  await clickText(page, leftPane(page), 1, 1);
  await page.keyboard.press("End");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type("gamma");
  await page.waitForTimeout(600);
  await page.keyboard.type("!");
  await expect(editor(page)).toHaveValue("gamma!");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(editor(page)).toHaveCount(0);
  await expect.poll(async () => (await texts(leftPane(page))).filter(Boolean)).toEqual(["alpha", "gamma!"]);
});
