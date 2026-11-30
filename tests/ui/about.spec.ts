import { readFileSync } from "node:fs";
import { test, expect } from "./fixtures";

test("About shows the build version, marked -dev outside release builds", async ({ page }) => {
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  const expected = process.env.COMPARECRAFT_VERSION?.trim() || `${version}-dev`;
  await page.goto("/tests/ui/");
  await page.locator(".menu-title", { hasText: "Help" }).click();
  await page.getByRole("menuitem", { name: "About CompareCraft", exact: true }).click();
  await expect(page.locator(".modal", { hasText: "About CompareCraft" })).toContainText(`CompareCraft ${expected}:`);
});

test("Reload and print chords are blocked while a dialog is open", async ({ page }) => {
  await page.goto("/tests/ui/");
  await page.locator(".menu-title", { hasText: "Help" }).click();
  await page.getByRole("menuitem", { name: "About CompareCraft", exact: true }).click();
  await expect(page.locator(".modal", { hasText: "About CompareCraft" })).toBeVisible();
  const prevented = await page.evaluate(() => {
    const ctrl = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "metaKey" : "ctrlKey";
    return [{ key: "F5" }, { key: "r", [ctrl]: true }, { key: "p", [ctrl]: true }].map((init) => {
      const e = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
      (document.activeElement ?? document.body).dispatchEvent(e);
      return e.defaultPrevented;
    });
  });
  expect(prevented).toEqual([true, true, true]);
  await expect(page.locator(".modal", { hasText: "About CompareCraft" })).toBeVisible();
});
