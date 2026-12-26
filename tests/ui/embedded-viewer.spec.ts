import { expect, test } from "@playwright/test";

test("unified patches distinguish header-like hunk lines and navigate deleted files", async ({ page }) => {
  await page.goto("/tests/ui/viewer.html");
  const patch = page.getByRole("region", { name: "Patch viewer" });
  await expect(patch.getByRole("status")).toContainText("1 of 2");
  await expect(patch.getByRole("button", { name: /one.txt/ })).toContainText("+1 −1");
  await expect(patch.locator(".pl-add").first()).toHaveText("+++ literal");
  await patch.getByRole("button", { name: "Next file" }).click();
  await expect(patch.getByRole("button", { name: /removed.txt/ })).toHaveAttribute("aria-current", "true");
  await expect(patch.getByText("-<img src=x>")).toBeInViewport();
  await expect(patch.locator("img, a, textarea")).toHaveCount(0);
});

test("picture comparison labels scaled previews, native dimensions and one-sided pixels", async ({ page }) => {
  await page.goto("/tests/ui/viewer.html");
  const view = page.getByRole("region", { name: "Picture comparison" });
  await expect(view.getByRole("img")).toHaveCount(3);
  await expect(view.getByText(/2048×1024/).first()).toBeVisible();
  await expect(view.getByRole("status")).toContainText("Scaled previews");
  await expect(view.getByRole("status")).toContainText("1 changed");
  await expect(view.getByRole("status")).toContainText(/1[,\s.]?024 left only/);
});

test("tables keep separate headers, mark changed cells and navigate aligned record numbers", async ({ page }) => {
  await page.goto("/tests/ui/viewer.html");
  const view = page.getByRole("region", { name: "Table comparison" });
  const left = view.getByRole("region", { name: "Before CSV" });
  const right = view.getByRole("region", { name: "After TSV" });
  await expect(left.getByRole("button", { name: "Key column 2: Price" })).toBeVisible();
  const key = right.getByRole("button", { name: "Key column 2: Cost" });
  await expect(key).toHaveAttribute("aria-pressed", "false");
  await key.click();
  await expect(key).toHaveAttribute("aria-pressed", "true");
  await expect(left.locator(".tchanged")).toHaveText("50");
  await expect(right.locator(".tchanged")).toHaveText("55");
  await expect(right.locator('[data-row="0"] .cc-number')).toContainText("2");
  await expect(view.getByRole("status")).toContainText("Headers differ");
  await expect(view.getByRole("status")).toContainText("1 left only");
  expect(await left.locator("[data-row]").count()).toBeLessThan(80);
  await view.getByRole("button", { name: "Next difference" }).click();
  await expect(left.getByTitle("multi\nline")).toBeVisible();
  await expect(left.getByRole("button", { name: "Key column 2: Price" })).toBeInViewport();
  await expect(right.locator('[data-kind="left"] .filler')).toHaveCount(2);
});

test("hex gaps retain each side's offsets and navigation only mounts visible bytes", async ({ page }) => {
  await page.goto("/tests/ui/viewer.html");
  const view = page.getByRole("region", { name: "Hex comparison" });
  const left = view.getByRole("region", { name: "Left bytes" });
  const right = view.getByRole("region", { name: "Right bytes" });
  await expect(left.locator(".hbytes .hmiss")).toHaveCount(1);
  await expect(right.locator(".hbytes .horph")).toHaveText("FF");
  await expect(right.locator(".hchars .horph")).toHaveText("·");
  await expect(left.locator(".hoff").nth(2)).toHaveText("00000002");
  await expect(right.locator(".hoff").nth(2)).toHaveText("00000003");
  await expect(view.getByRole("status")).toContainText("1 right only");
  expect(await left.locator(".hbytes .hb").count()).toBeLessThan(600);
  await view.getByRole("button", { name: "Next difference" }).click();
  await expect(left.locator(".hbytes .horph")).toHaveText("5A");
  await expect(right.locator(".hbytes .hmiss")).toHaveCount(1);
  await expect(left.locator(".hchars .horph")).toHaveText("Z");
  await expect(view.getByRole("status")).toContainText("Difference 2 of 2");
  await view.getByRole("button", { name: "Previous difference" }).click();
  await expect(right.locator(".hbytes .horph")).toHaveText("FF");
});

test("read-only viewers have independent navigation, scoped styles and a bounded row window", async ({ page }) => {
  await page.goto("/tests/ui/viewer.html");
  const first = page.getByRole("region", { name: "First comparison" });
  const second = page.getByRole("region", { name: "Second comparison" });
  await expect(first.getByText("old", { exact: true })).toBeVisible();
  await expect(first.locator("input, textarea, [contenteditable]")).toHaveCount(0);
  expect(await first.locator("[data-row]").count()).toBeLessThan(120);
  await first.getByRole("button", { name: "Next difference" }).click();
  await expect(first.getByRole("region", { name: "Before" }).getByText(/Last change/)).toBeInViewport();
  await expect(first.getByRole("region", { name: "After" }).getByText(/LAST CHANGE/)).toBeInViewport();
  await expect(second.getByText("Last change")).toHaveCount(0);
  await page.getByRole("button", { name: "Restore in new view" }).click();
  const restored = page.getByRole("region", { name: "Restored comparison" });
  await expect(restored.getByRole("status")).toContainText("Difference 2 of 2");
  await expect(restored.getByRole("region", { name: "Before" }).getByText(/Last change/)).toBeVisible();
  await first.getByRole("button", { name: "Previous difference" }).click();
  await expect(first.getByText("old", { exact: true })).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("style");
});
