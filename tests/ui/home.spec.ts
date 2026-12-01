import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";
import type { Session } from "../../src/api";

const DAY_MS = 86_400_000;
const THREE_DAYS = 3;
/** A text comparison has a left and a right pane. */
const TEXT_PANES = 2;

/** Opens Home with these sessions in the page-local session store (see tests/ui/main.tsx). */
async function openHome(page: Page, sessions: Session[]) {
  await page.addInitScript((seed) => {
    (window as Window & { __comparecraftSessions?: unknown }).__comparecraftSessions = seed;
  }, sessions);
  await page.goto("/tests/ui/");
  await expect(page.locator(".home")).toBeVisible();
}

const tree = (page: Page) => page.getByRole("tree", { name: "Sessions" });
const row = (page: Page, name: string) => tree(page).getByRole("button", { name, exact: true });
const openTabs = (page: Page) => page.locator(".tab:not(.home-tab)");

function seed(): Session[] {
  const now = Date.now();
  const session = (id: string, name: string, kind: Session["kind"], age: number, saved: boolean, paths: string[]): Session =>
    ({ id, name, kind, paths, options: {}, modified: now - age * DAY_MS, saved });
  return [
    session("a", "alpha <--> beta", "folder", THREE_DAYS, false, ["/work/alpha", "/work/beta"]),
    session("b", "notes.txt <--> notes.txt", "text", 0, false, ["/l/notes.txt", "/r/notes.txt"]),
    session("c", "Release check", "folder", THREE_DAYS, true, ["/srv/v1", "/srv/v2"]),
  ];
}

test("the sessions tree groups saved and auto-saved sessions by age", async ({ page }) => {
  await openHome(page, seed());
  await expect(tree(page).getByRole("button", { name: "Saved", exact: true })).toBeVisible();
  await expect(row(page, "Release check")).toBeVisible();
  await expect(tree(page).getByRole("button", { name: "Today", exact: true })).toBeVisible();
  await expect(tree(page).getByRole("button", { name: "3 days ago", exact: true })).toBeVisible();
  await expect(row(page, "alpha <--> beta")).toBeVisible();
  // New starts collapsed and lists every comparison type when opened.
  await expect(row(page, "Hex Compare")).toHaveCount(0);
  await tree(page).getByRole("button", { name: "New", exact: true }).click();
  await expect(row(page, "Hex Compare")).toBeVisible();
});

test("selecting a session shows its paths, and Open opens it", async ({ page }) => {
  await openHome(page, seed());
  const detail = page.getByRole("region", { name: "Selected session" });
  await expect(detail).toHaveCount(0);
  await row(page, "alpha <--> beta").click();
  await expect(detail).toContainText("alpha <--> beta");
  await expect(detail).toContainText("/work/alpha");
  await expect(detail).toContainText("/work/beta");
  await detail.getByRole("button", { name: "Open", exact: true }).click();
  await expect(openTabs(page)).toHaveCount(1);
});

test("search filters the tree and minus deletes the selected session", async ({ page }) => {
  await openHome(page, seed());
  await page.getByRole("searchbox", { name: "Search sessions" }).fill("notes");
  await expect(row(page, "notes.txt <--> notes.txt")).toBeVisible();
  await expect(row(page, "alpha <--> beta")).toHaveCount(0);
  await row(page, "notes.txt <--> notes.txt").click();
  await page.getByRole("button", { name: "Delete session" }).click();
  await expect(row(page, "notes.txt <--> notes.txt")).toHaveCount(0);
});

test("clicking a comparison icon opens an empty comparison of that kind", async ({ page }) => {
  await openHome(page, []);
  await page.locator(".kind-grid").getByRole("button", { name: "Text Compare" }).click();
  await expect(openTabs(page)).toHaveCount(1);
  await expect(page.locator(".tab-view:visible .tpane")).toHaveCount(TEXT_PANES);
});
