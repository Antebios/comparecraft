import { join } from "node:path";
import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

test.setTimeout(60_000);

type Harness = { calls: string[]; messages: string[]; states: { options: Record<string, unknown> }[] };

async function openText(page: Page, paths: string[], desktop: boolean, options: Record<string, unknown> = {}) {
  await page.addInitScript(({ paths, desktop, options }) => {
    const w = window as unknown as {
      acquireVsCodeApi: () => unknown;
      harness: Harness;
    };
    w.harness = { calls: [], messages: [], states: [] };
    let state: unknown;
    w.acquireVsCodeApi = () => ({
      getState: () => state,
      setState: (value: unknown) => { state = value; },
      postMessage: async (m: { type: string; id: number; method: string; params?: Record<string, unknown>; state: Harness["states"][number] }) => {
        if (m.type === "state") { w.harness.states.push(m.state); return; }
        w.harness.calls.push(m.method);
        if (m.method === "message") w.harness.messages.push(String(m.params?.message));
        let result: unknown = null;
        let error: string | undefined;
        try {
          if (m.method === "init") result = { paths, options };
          if (m.method === "capabilities") result = { desktop, restricted: false, reports: false, tools: [] };
          if (m.method === "invoke") {
            const response = await fetch("/test-invoke", { method: "POST", body: JSON.stringify(m.params) });
            result = await response.json();
            if (!response.ok) throw new Error((result as { error: string }).error);
          }
        } catch (e) {
          error = String(e);
        }
        window.dispatchEvent(new MessageEvent("message", {
          data: { type: "response", id: m.id, ok: !error, result, error },
        }));
      },
    });
  }, { paths, desktop, options });
  await page.goto("/tests/ui/embedded.html");
  await expect(page.locator(".trow").first()).toBeVisible();
}

test("embedded text shows line numbers, persists the toggle, and launches the current desktop session", async ({ page, folders }) => {
  await folders.pair("embedded.txt", "one\ntwo\n", "one\nTWO\n");
  await openText(page, [join(folders.left, "embedded.txt"), join(folders.right, "embedded.txt")], true);
  await page.evaluate(() => {
    document.body.classList.add("vscode-dark");
    document.body.style.setProperty("--vscode-editorLineNumber-foreground", "#aabbcc");
  });
  const number = page.locator(".tpane .trow .ln").first();
  await expect(number).toBeVisible();
  await expect(number).toHaveText("1");
  await expect(number).toHaveCSS("color", "rgb(170, 187, 204)");
  await page.getByRole("button", { name: "View", exact: true }).click();
  const item = page.getByRole("menuitemcheckbox", { name: "Line Numbers" });
  await expect(item).toHaveAttribute("aria-checked", "true");
  await item.click();
  await expect(number).toBeHidden();
  await expect.poll(() => page.evaluate(() => (window as unknown as { harness: Harness }).harness.states.at(-1)?.options.lineNumbers)).toBe(false);
  await page.getByRole("button", { name: "Session", exact: true }).click();
  await page.getByRole("menuitem", { name: "Open in Desktop App", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { harness: Harness }).harness.calls.includes("desktopSession"))).toBe(true);
});

test("embedded restored line-number preference works while remote hosts hide desktop launch", async ({ page, folders }) => {
  await folders.pair("remote.txt", "one\n", "two\n");
  await openText(page, [join(folders.left, "remote.txt"), join(folders.right, "remote.txt")], false, { lineNumbers: false });
  const number = page.locator(".tpane .trow .ln").first();
  await expect(number).toBeHidden();
  await page.getByRole("button", { name: "View", exact: true }).click();
  const item = page.getByRole("menuitemcheckbox", { name: "Line Numbers" });
  await expect(item).toHaveAttribute("aria-checked", "false");
  await item.click();
  await expect(number).toBeVisible();
  await page.getByRole("button", { name: "Session", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Open in Desktop App", exact: true })).toHaveCount(0);
});

test("embedded desktop launch explains unsaved edits and allows launch after saving", async ({ page, folders }) => {
  await folders.pair("dirty.txt", "one\n", "two\n");
  await openText(page, [join(folders.left, "dirty.txt"), join(folders.right, "dirty.txt")], true);
  await page.locator(".tpane .trow").first().dblclick();
  const editor = page.locator("input.line-edit");
  await editor.fill("edited");
  await editor.press("Enter");
  await page.getByRole("button", { name: "Session", exact: true }).click();
  await page.getByRole("menuitem", { name: "Open in Desktop App", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { harness: Harness }).harness.messages)).toContainEqual(expect.stringMatching(/Save the changes/));
  expect(await page.evaluate(() => (window as unknown as { harness: Harness }).harness.calls.includes("desktopSession"))).toBe(false);
  await page.keyboard.press("Control+s");
  await expect(page.locator(".tpane .trow .tx").first()).toHaveText("edited");
  await page.getByRole("button", { name: "Session", exact: true }).click();
  await page.getByRole("menuitem", { name: "Open in Desktop App", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { harness: Harness }).harness.calls.includes("desktopSession"))).toBe(true);
});
