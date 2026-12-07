import { test, expect } from "./fixtures";
import type { Session } from "../../src/api";

const DIALOG_PATH = "/tmp/shared-session.json";

test("a session exports to a file and imports back, asking before it replaces one", async ({ page }) => {
  const mine: Session = { id: "mine", name: "Release check", kind: "text", paths: ["/a.txt", "/b.txt"], options: {}, modified: 2, saved: true };
  const shared: Session = { id: "shared", name: "From a colleague", kind: "folder", paths: ["/team/a", "/team/b"], options: {}, modified: 1, saved: false };
  let stored: Session[] = [mine];
  const exported: { path: string; sessionIds: string[] }[] = [];
  const imported: Session[][] = [];
  await page.route("**/test-invoke", (route) => {
    const { cmd, args } = route.request().postDataJSON();
    if (cmd === "list_sessions") return route.fulfill({ json: stored });
    if (cmd === "export_settings") {
      exported.push({ path: args.path, sessionIds: args.sessionIds });
      return route.fulfill({ json: null });
    }
    if (cmd === "read_settings_file") return route.fulfill({ json: { settings: null, sessions: [shared] } });
    if (cmd === "import_sessions") {
      imported.push(args.sessions);
      const ids = new Set((args.sessions as Session[]).map((s) => s.id));
      stored = [...stored.filter((s) => !ids.has(s.id)), ...args.sessions];
      return route.fulfill({ json: null });
    }
    return route.continue();
  });
  const asked: string[] = [];
  await page.exposeFunction("recordAsk", (text: string) => asked.push(text));
  await page.addInitScript((path) => {
    window.addEventListener("comparecraft-test-ask", (e) => void (window as unknown as { recordAsk: (t: string) => void }).recordAsk((e as CustomEvent).detail.text));
    (window as Window & { __comparecraftDialogPath?: string }).__comparecraftDialogPath = path;
  }, DIALOG_PATH);
  await page.goto("/tests/ui/");
  const savedRow = (name: string) => page.locator(".session-list li", { hasText: name });
  await expect(savedRow("Release check")).toBeVisible({ timeout: 15000 });

  await savedRow("Release check").getByRole("button", { name: "Export session" }).click();
  await expect.poll(() => exported).toEqual([{ path: DIALOG_PATH, sessionIds: ["mine"] }]);

  // A new session is added without asking, as a saved session.
  await page.getByRole("button", { name: "Import session…" }).click();
  await expect(savedRow("From a colleague")).toBeVisible();
  expect(imported).toHaveLength(1);
  expect(imported[0][0]).toMatchObject({ id: "shared", saved: true });
  expect(asked).toEqual([]);

  // Importing it again asks before replacing it.
  await page.getByRole("button", { name: "Import session…" }).click();
  await expect.poll(() => asked).toEqual(["Replace the existing session(s) From a colleague?"]);
});
