import { test, expect, folderTab } from "./fixtures";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";

type MovedCall = { tab: { kind: string; paths: string[]; sessionId: string }; x: number | null; y: number | null };
interface Point {
  x: number;
  y: number;
}

/** Waits for a comparison to load its files. */
const LOAD_TIMEOUT = 15000;
/** Moves past the drag threshold, so the press becomes a drag. */
const NUDGE = 8;
/** Mouse steps of each part of a drag. */
const STEPS = 8;
/** Lands a dragged tab left of the middle of the tab it is dropped on. */
const BEFORE = 20;
/** Far enough below the tab bar to move the tab to a new window. */
const OFF_BAR = 300;
const HALF = 2;

const movedTabs = (page: Page): Promise<MovedCall[]> =>
  page.evaluate(() => (window as Window & { __comparecraftMovedTabs?: MovedCall[] }).__comparecraftMovedTabs ?? []);

async function center(el: Locator): Promise<Point> {
  const box = (await el.boundingBox())!;
  return { x: box.x + box.width / HALF, y: box.y + box.height / HALF };
}

/** Presses on `from` and moves to `to` without releasing. */
async function dragTo(page: Page, from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + NUDGE, from.y, { steps: STEPS });
  await page.mouse.move(to.x, to.y, { steps: STEPS });
}

test("dragging a tab along the tab bar reorders it, and dropping it off the bar moves it to a new window", async ({ page, folders }) => {
  await folders.pair("a.txt", "one\n", "uno!\n");
  await folders.pair("c.txt", "two\n", "dos!!\n");
  await folders.open(page);
  const tabs = page.locator(".tab:not(.home-tab)");
  const firstRow = page.locator(".tab-view:visible .tpane").first().locator(".trow").first();
  await page.locator(".frow").filter({ hasText: "a.txt" }).dblclick();
  await expect(firstRow).toContainText("one", { timeout: LOAD_TIMEOUT });
  await folderTab(page).click();
  await page.locator(".frow").filter({ hasText: "c.txt" }).dblclick();
  await expect(firstRow).toContainText("two", { timeout: LOAD_TIMEOUT });
  await expect(tabs.last()).toContainText("c.txt");

  // Along the bar: c.txt goes in front of the folder tab.
  const first = await center(tabs.first());
  await dragTo(page, await center(tabs.last()), { x: first.x - BEFORE, y: first.y });
  await page.mouse.up();
  await expect(tabs.first()).toContainText("c.txt");
  await expect(tabs.nth(1)).toContainText("Folder Compare");
  expect(await movedTabs(page)).toHaveLength(0);

  // Off the bar: a.txt leaves this window for a new one at the drop point.
  const from = await center(tabs.filter({ hasText: "a.txt" }));
  await dragTo(page, from, { x: from.x, y: from.y + OFF_BAR });
  await expect(page.locator(".tab-ghost")).toContainText("Move to new window");
  await page.mouse.up();
  await expect(tabs.filter({ hasText: "a.txt" })).toHaveCount(0);
  await expect(page.locator(".tab-ghost")).toHaveCount(0);
  const [moved] = await movedTabs(page);
  expect(moved.tab.kind).toBe("text");
  expect(moved.tab.paths).toEqual([join(folders.left, "a.txt"), join(folders.right, "a.txt")]);
  expect(typeof moved.x).toBe("number");
  expect(typeof moved.y).toBe("number");
});

test("Move Tab to New Window on the tab's context menu", async ({ page, folders }) => {
  await folders.pair("a.txt", "one\n", "uno!\n");
  await folders.open(page);
  await folderTab(page).click({ button: "right" });
  await page.locator(".ctx-menu").getByText("Move Tab to New Window").click();
  await expect(page.locator(".tab:not(.home-tab)")).toHaveCount(0);
  const [moved] = await movedTabs(page);
  expect(moved.tab.kind).toBe("folder");
  expect(moved.tab.paths).toEqual([folders.left, folders.right]);
  expect(moved.x).toBeNull();
});

test("a window opened for a moved tab shows that tab", async ({ page, folders }) => {
  await folders.pair("a.txt", "one\n", "uno!\n");
  const tab = {
    kind: "text", paths: [join(folders.left, "a.txt"), join(folders.right, "a.txt")], titles: [], readOnly: [],
    options: {}, sessionId: "moved-session",
  };
  await page.goto(`/tests/ui/?movedTab=${encodeURIComponent(JSON.stringify(tab))}`);
  await expect(page.locator(".tab:not(.home-tab)")).toHaveCount(1);
  await expect(page.locator(".tab.active")).toContainText("a.txt");
  await expect(page.locator(".tab-view:visible .tpane").first().locator(".trow").first()).toContainText("one", { timeout: LOAD_TIMEOUT });
});
