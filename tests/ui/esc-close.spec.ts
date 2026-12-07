import { test, expect, folderTab } from "./fixtures";

test("Esc closes the current view and returns to the view that opened it, down to Home", async ({ page, folders }) => {
  // Sizes differ, so the folder comparison marks both files as different.
  await folders.pair("a.txt", "one\n", "uno!\n");
  await folders.pair("c.txt", "two\n", "dos!!\n");
  await folders.open(page);
  const tabs = page.locator(".tab:not(.home-tab)");
  const view = page.locator(".tab-view:visible");
  const firstRow = view.locator(".tpane").first().locator(".trow").first();

  await page.locator(".frow").filter({ hasText: "a.txt" }).dblclick();
  await expect(firstRow).toContainText("one", { timeout: 15000 });
  await folderTab(page).click();
  await page.locator(".frow").filter({ hasText: "c.txt" }).dblclick();
  await expect(firstRow).toContainText("two", { timeout: 15000 });
  await expect(tabs).toHaveCount(3);

  // c.txt's neighbour tab is a.txt, but Esc goes back to the folder view that opened it.
  await page.keyboard.press("Escape");
  await expect(tabs).toHaveCount(2);
  await expect(folderTab(page)).toHaveClass(/active/);

  await page.keyboard.press("Escape");
  await expect(tabs).toHaveCount(1);
  await expect(firstRow).toContainText("one");

  await page.keyboard.press("Escape");
  await expect(tabs).toHaveCount(0);
  await expect(page.locator(".home-tab")).toHaveClass(/active/);
});

test("Esc in an input or with a dialog open does not close the view", async ({ page, folders }) => {
  await folders.pair("a.txt", "one\n", "uno!\n");
  await folders.open(page);
  const tabs = page.locator(".tab:not(.home-tab)");
  await page.locator(".frow").filter({ hasText: "a.txt" }).dblclick();
  await expect(tabs).toHaveCount(2, { timeout: 15000 });
  await page.keyboard.press("Control+f");
  await expect(page.locator(".findbar input").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".findbar")).toHaveCount(0);
  await expect(tabs).toHaveCount(2);
});
