import { test, expect, type Page } from "@playwright/test";

type Harness = { calls: { method: string; params?: Record<string, unknown> }[]; states: Record<string, unknown>[]; forwarded: string[] };
const harness = (page: Page) => page.evaluate(() => (window as unknown as { harness: Harness }).harness);
test.setTimeout(60_000);

/** Mock only the platform transport: this exercises the actual bundled shared folder frontend. */
type FolderOps = { change: boolean; trash: boolean; times: boolean; attributes: boolean; windows: boolean; sync: boolean; merge: boolean; snapshots: boolean };
type Capabilities = { desktop: boolean; revealInOS: boolean; restricted: boolean; reports?: boolean; folderOps?: Partial<FolderOps>; tools?: string[]; openInOS?: boolean };
/** A local or remote disk. */
const DISK: Omit<FolderOps, "sync" | "merge" | "snapshots"> = { change: true, trash: true, times: true, attributes: true, windows: false };
async function openFolder(page: Page, config: { failOpen?: boolean; failSave?: boolean; earlyReceipt?: boolean; locked?: boolean; editorFont?: string; folders?: boolean; unsupported?: string[]; capabilities?: Capabilities; merge?: boolean; sessions?: unknown[] } = {}) {
  await page.addInitScript((config) => {
    const w = window as unknown as {
      acquireVsCodeApi: () => unknown;
      harness: Harness;
    };
    w.harness = { calls: [], states: [], forwarded: [] };
    // VS Code's webview wrapper listens on the window before the page's scripts run and forwards
    // every keydown it sees to the workbench keybindings.
    window.addEventListener("keydown", (e) => {
      w.harness.forwarded.push([e.shiftKey && "Shift", e.ctrlKey && "Ctrl", e.altKey && "Alt", e.key].filter(Boolean).join("+"));
    });
    let state: unknown;
    let token = 0;
    const event = (name: string, payload: unknown) => window.dispatchEvent(new MessageEvent("message", {
      data: { type: "event", event: name, payload },
    }));
    w.acquireVsCodeApi = () => ({
      getState: () => state,
      setState: (value: unknown) => { state = value; },
      postMessage: (m: { type: string; id?: number; method: string; params?: Record<string, unknown>; state?: Record<string, unknown> }) => {
        if (m.type === "state") { w.harness.states.push(m.state!); return; }
        w.harness.calls.push({ method: m.method, params: m.params });
        let result: unknown = null;
        let error: string | undefined;
        if (m.method === "init") result = config.merge
          ? { kind: "fmerge", paths: ["/left", "/right", "/base", "/left"], options: {} }
          : {
            kind: "folder", paths: ["/left", "/right"], sessionId: "restored-id", sessionName: "Saved Folder",
            locked: !!config.locked, options: { folder: { criteria: "timesize" } },
          };
        if (m.method === "ask") result = true;
        if (m.method === "save") result = "/out/left.ccsnap";
        if (m.method === "invoke") {
          const cmd = m.params?.cmd;
          const args = (m.params?.args ?? {}) as Record<string, unknown>;
          if (cmd === "load_settings") result = { editorFont: config.editorFont ?? "", openWith: [{ name: "Dangerous external", command: "external %F" }] };
          if (cmd === "list_sessions") result = config.sessions ?? [];
          if (cmd === "find_session") result = { id: "saved-id", name: "Saved Folder", kind: "folder", paths: ["/left", "/right"], options: {}, saved: true, locked: !!config.locked };
          if (cmd === "save_session" && config.failSave && (args.session as { saved: boolean }).saved) error = "Storage unavailable";
          // Paths with an extension are files; others are folders.
          if (cmd === "path_info") result = { path: args.path, exists: true, isDir: !/\.\w+$/.test(String(args.path)), size: 5, modified: 1000, kind: "text" };
          // Right-side files are newer, as in the comparison below.
          if (cmd === "item_info") result = (args.paths as string[]).map((p) => ({ exists: true, dir: false, size: 5, modified: p.startsWith("/right") ? 2000 : 1000, mode: 0o644 }));
          if (cmd === "execute_actions") result = (args.actions as { rel: string; op: string }[]).map((a) => ({ rel: a.rel, op: a.op, ok: true }));
          if (cmd === "save_snapshot") result = 3;
          if (cmd === "make_report") result = args.target === "browser" ? "" : "<html><body>report</body></html>";
          if (cmd === "compare_folder_merge") {
            const side = (size: number, modified: number) => ({ name: "x", size, modified });
            result = {
              items: [
                { rel: "a.txt", name: "a.txt", status: "right", left: side(3, 1000), right: side(5, 2000), base: side(3, 1000), output: side(3, 1000) },
                { rel: "c.txt", name: "c.txt", status: "conflict", left: side(4, 1500), right: side(6, 2000), base: side(3, 1000), output: side(4, 1500) },
              ],
              summary: { same: 0, left: 0, right: 1, both: 0, conflict: 1 },
            };
          }
          if (cmd === "plan_sync") result = [
            { op: "copy", from: "/left/pair.txt", to: "/right/pair.txt", rel: "pair.txt", dir: false, size: 5 },
            ...(String(args.mode).startsWith("mirror") ? [{ op: "delete", to: "/right/extra.txt", rel: "extra.txt", dir: false, size: 3 }] : []),
          ];
          const file = (rel: string, status: string, right = 2000) => ({
            name: rel.split("/").pop(), rel, dir: false, status, ...(status === "diff" ? { newer: "right" } : {}),
            left: { name: rel.split("/").pop(), size: 5, modified: 1000 },
            right: { name: rel.split("/").pop(), size: 5, modified: right },
          });
          const folder = (name: string, status: string, child: unknown) => ({
            name, rel: name, dir: true, status, left: { name, size: 0, modified: 1000 }, right: { name, size: 0, modified: 1000 }, children: [child],
          });
          if (cmd === "compare_folders") result = {
            root: {
              name: "", rel: "", dir: true, status: "diff",
              children: config.folders
                ? [folder("older", "diff", file("older/pair.txt", "diff")), folder("same", "same", file("same/s.txt", "same", 1000))]
                : [file("pair.txt", "diff")],
            },
            summary: { files: 1, same: 0, similar: 0, diff: 1, leftOnly: 0, rightOnly: 0, errors: 0 },
          };
        }
        if (m.method === "folderSupport") result = { unsupported: config.unsupported ?? [] };
        if (m.method === "capabilities") result = config.capabilities ?? { desktop: true, revealInOS: true, restricted: false };
        if (m.method === "dropPaths") result = (m.params?.uris as string[]).map((uri) => decodeURIComponent(new URL(uri).pathname));
        if (m.method === "openTab") {
          if (config.failOpen) error = "Child panel unavailable";
          else result = m.params?.origin ? { originToken: `token-${++token}` } : null;
        }
        queueMicrotask(() => {
          window.dispatchEvent(new MessageEvent("message", { data: { type: "response", id: m.id, ok: !error, result, error } }));
          if (m.method === "openTab" && config.earlyReceipt && result) event("folder-comparison", {
            token: (result as { originToken: string }).originToken,
            receipt: { paths: ["/left/pair.txt", "/right/pair.txt"], result: { status: "same", content: "same" } },
          });
        });
      },
    });
  }, config);
  await page.goto("/tests/ui/embedded.html");
  await expect(page.locator(config.merge ? ".fm-row:not(.fm-head)" : ".frow").first()).toBeVisible();
}

test("embedded font inheritance overrides desktop font settings without enumerating fonts", async ({ page }) => {
  await openFolder(page, { editorFont: "serif" });
  await page.evaluate(() => {
    document.body.classList.add("vscode-light");
    document.body.style.setProperty("--vscode-editor-font-family", '"Embedded Test Mono"');
  });
  await expect(page.locator(".path-input").first()).toHaveCSS("font-family", '"Embedded Test Mono", monospace');
  expect((await harness(page)).calls.some((call) => call.method === "invoke" && call.params?.cmd === "list_font_families")).toBe(false);
});

test("embedded folder icons follow the VS Code dark theme colors", async ({ page }) => {
  await openFolder(page, { folders: true });
  await page.evaluate(() => document.body.classList.add("vscode-dark"));
  const fill = (rel: string, side: number) => page.locator(`.frow[title="${rel}"] .fside`).nth(side).locator(".fi-body").evaluate((el) => getComputedStyle(el).fill);
  expect(await fill("older", 0)).toBe("rgb(125, 132, 148)");
  expect(await fill("older", 1)).toBe("rgb(255, 143, 143)");
  expect(await fill("same", 0)).toBe("rgb(216, 178, 90)");
});

test("embedded drops take VS Code URIs, refuse files on a folder view and explain system file-manager drops", async ({ page }) => {
  await openFolder(page);
  /** Dispatches a browser drag onto an element: enter and over, then drop unless `hover`. */
  const drag = (selector: string, data: { uris?: string[]; file?: boolean; hover?: boolean }) => page.evaluate(([selector, data]) => {
    const r = document.querySelector(selector)!.getBoundingClientRect();
    const dt = new DataTransfer();
    if (data.uris) dt.setData("text/uri-list", data.uris.join("\r\n"));
    if (data.file) dt.items.add(new File(["x"], "a.txt"));
    const init = { dataTransfer: dt, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, bubbles: true, cancelable: true };
    const el = document.elementFromPoint(init.clientX, init.clientY)!;
    for (const type of data.hover ? ["dragenter", "dragover"] : ["dragenter", "dragover", "drop"]) el.dispatchEvent(new DragEvent(type, init));
  }, [selector, data] as const);
  const messages = async () => (await harness(page)).calls.filter((c) => c.method === "message").map((c) => String(c.params?.message));

  await drag('.pathbar[data-side="0"]', { uris: ["file:///other%20left"], hover: true });
  await expect(page.locator('.pathbar[data-side="0"]')).toHaveClass(/drop-target/);
  await drag('.pathbar[data-side="0"]', { uris: ["file:///other%20left"] });
  await expect(page.locator(".drop-target")).toHaveCount(0);
  await expect.poll(async () => (await harness(page)).calls.some((c) => c.method === "dropPaths")).toBe(true);
  await expect.poll(async () => (await harness(page)).calls.some((c) =>
    c.params?.cmd === "compare_folders" && (c.params.args as { left?: string }).left === "/other left")).toBe(true);

  await drag(".fscroll", { uris: ["file:///notes.txt"] });
  await expect.poll(messages).toContainEqual(expect.stringMatching(/compares folders/));
  await drag(".fscroll", { file: true });
  await expect.poll(messages).toContainEqual(expect.stringMatching(/Hold Shift and drag files from the VS Code Explorer/));
});

test("embedded folder hides deferred commands, nested external apps and shortcuts", async ({ page }) => {
  // A host that doesn't allow file operations (an older extension, or Restricted Mode).
  await openFolder(page);
  await expect(page.getByText("Folder comparison reads saved files on disk.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Copy|Delete|Synchronize/ })).toHaveCount(0);
  await page.locator(".frow").click({ button: "right" });
  await expect(page.locator(".ctx-menu").getByText(/Copy to|Move to|Delete|Rename|Attributes|Touch|New Folder|Report|Synchronize/)).toHaveCount(0);
  await page.locator(".ctx-menu").getByText("Open With", { exact: true }).hover();
  await expect(page.getByText("Text Compare", { exact: true })).toBeVisible();
  // External tools are the host's (VS Code settings), never the webview's settings. Where this computer's
  // applications can't open files, VS Code's editor does.
  await expect(page.getByText(/Dangerous external|Associated Application|Folder Sync/)).toHaveCount(0);
  await expect(page.getByText("VS Code Editor", { exact: true })).toBeVisible();
  // Revealing is VS Code's (Explorer view or the system file manager), never an external program of the webview.
  await expect(page.getByText("Show in File Manager", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator(".frow").click();
  for (const key of ["Control+r", "Control+l", "Delete", "Shift+Delete", "F2", "Insert", "Control+Shift+r"]) await page.keyboard.press(key);
  expect((await harness(page)).calls.filter((c) => c.method === "invoke").some((c) => /execute|sync|spawn|report/.test(String(c.params?.cmd)))).toBe(false);
  await page.getByRole("button", { name: "Session", exact: true }).click();
  await expect(page.getByText(/Merge Base Folders|Sync Base Folders|Folder Compare Report/)).toHaveCount(0);
  await expect(page.getByText("Save Snapshot…", { exact: true })).toHaveCount(0);
  await page.getByText("Session Settings…", { exact: true }).click();
  // Snapshot files stand in for folders here too.
  await expect(page.getByText("A snapshot file (.ccsnap) can be used in place of a folder.")).toBeVisible();
});

test("Open With runs the host's external tools and default application with the selected files", async ({ page }) => {
  await openFolder(page, { capabilities: { desktop: true, revealInOS: true, restricted: false, tools: ["Meld", "Kaleidoscope"], openInOS: true } });
  const row = page.locator(".frow").first();
  const box = (await row.boundingBox())!;
  const openWith = async () => {
    await row.click({ button: "right", position: { x: 10, y: box.height / 2 } });
    await page.locator(".ctx-menu").getByText("Open With", { exact: true }).hover();
  };
  await openWith();
  await expect(page.getByText("Kaleidoscope", { exact: true })).toBeVisible();
  await expect(page.getByText("Dangerous external", { exact: true })).toHaveCount(0);
  await page.getByText("Meld", { exact: true }).click();
  // As on the desktop: %1/%2 are the pair, %F the items on the side clicked.
  await expect.poll(async () => (await harness(page)).calls.find((c) => c.method === "runTool")?.params).toEqual({
    index: 0, name: "Meld", left: "/left/pair.txt", right: "/right/pair.txt", files: ["/left/pair.txt"],
  });
  await openWith();
  await page.getByText("Associated Application", { exact: true }).click();
  await expect.poll(async () => (await harness(page)).calls.find((c) => c.method === "openPath")?.params).toEqual({ path: "/left/pair.txt" });
  expect((await harness(page)).calls.some((c) => c.params?.cmd === "spawn_command")).toBe(false);
});

test("file operations work like the desktop app where the host allows them", async ({ page }) => {
  await openFolder(page, { capabilities: { desktop: false, revealInOS: false, restricted: false, folderOps: DISK } });
  await expect(page.getByRole("button", { name: /Copy/ })).toHaveCount(2);
  await expect(page.getByRole("button", { name: /Delete/ })).toHaveCount(1);
  await expect(page.getByRole("button", { name: /Sync/ })).toHaveCount(0);
  // Right-click the left side: the row popup copies its items to the right.
  const row = page.locator(".frow").first();
  const box = (await row.boundingBox())!;
  await row.click({ button: "right", position: { x: 10, y: box.height / 2 } });
  const menu = page.locator(".ctx-menu");
  for (const label of ["Copy to Right", "Move to Right", "Copy to Folder…", "Move to Folder…", "Delete…", "Rename…", "Attributes…", "Touch…", "New Folder…"])
    await expect(menu.getByText(label, { exact: true })).toBeVisible();
  await expect(menu.getByText(/Synchronize/)).toHaveCount(0);
  await menu.getByText("Copy to Right", { exact: true }).click();
  await expect(page.locator(".modal")).toContainText("Copy to Side");
  await expect(page.locator(".modal")).not.toContainText("Modification times aren't kept");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  // The right file is newer, so replacing it needs confirmation.
  await expect(page.locator(".modal")).toContainText("Confirm File Replace");
  await page.getByRole("button", { name: "Yes", exact: true }).click();
  const executed = async () => (await harness(page)).calls.filter((c) => c.params?.cmd === "execute_actions").map((c) => c.params?.args);
  await expect.poll(async () => (await executed())[0]).toMatchObject({
    actions: [{ op: "copy", from: "/left/pair.txt", to: "/right/pair.txt", rel: "pair.txt" }], backup: null,
  });
  await expect.poll(async () => (await harness(page)).calls.filter((c) => c.params?.cmd === "compare_folders").length).toBe(2);
  // Ctrl+R belongs to the panel here (VS Code would open Open Recent) and asks before copying.
  await row.click({ position: { x: 10, y: box.height / 2 } });
  await page.keyboard.press("Control+r");
  await expect(page.locator(".modal")).toContainText("Copy to Side");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect((await harness(page)).forwarded).not.toContain("Ctrl+r");
  expect(await executed()).toHaveLength(1);
  // Delete goes to the recycle bin by default, as on the desktop.
  await page.keyboard.press("Delete");
  await expect(page.locator(".modal")).toContainText("Delete selected files.");
  await expect(page.getByRole("checkbox", { name: "Use recycle bin if possible" })).toBeChecked();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect.poll(async () => (await executed())[1]).toMatchObject({ actions: [{ op: "delete", to: "/left/pair.txt" }], useTrash: true });
  // Attributes are those of the extension host's machine (a Windows host shows the read-only attribute).
  await row.click({ button: "right", position: { x: 10, y: box.height / 2 } });
  await menu.getByText("Attributes…", { exact: true }).click();
  await expect(page.locator(".modal")).toContainText("Permissions (octal)");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new MessageEvent("message", {
    data: { type: "event", event: "host-capabilities", payload: { desktop: false, revealInOS: false, restricted: false, folderOps: { change: true, trash: true, times: true, attributes: true, windows: true } } },
  })));
  await row.click({ button: "right", position: { x: 10, y: box.height / 2 } });
  await menu.getByText("Attributes…", { exact: true }).click();
  await expect(page.locator(".modal")).toContainText("Read-only");
  await expect(page.locator(".modal")).not.toContainText("Permissions (octal)");
});

test("folders without a recycle bin or modification times say so and offer only what the host can do", async ({ page }) => {
  // A virtual workspace or VS Code for the Web: VS Code's file system API only.
  await openFolder(page, { capabilities: { desktop: false, revealInOS: false, restricted: false, folderOps: { change: true } } });
  const row = page.locator(".frow").first();
  const box = (await row.boundingBox())!;
  await row.click({ button: "right", position: { x: 10, y: box.height / 2 } });
  const menu = page.locator(".ctx-menu");
  await expect(menu.getByText("Copy to Right", { exact: true })).toBeVisible();
  await expect(menu.getByText("Rename…", { exact: true })).toBeVisible();
  await expect(menu.getByText(/Attributes|Touch/)).toHaveCount(0);
  await menu.getByText("Copy to Right", { exact: true }).click();
  await expect(page.locator(".modal")).toContainText("Modification times aren't kept here");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await row.click({ position: { x: 10, y: box.height / 2 } });
  await page.keyboard.press("Delete");
  await expect(page.locator(".modal")).toContainText("Delete selected files permanently.");
  await expect(page.locator(".modal")).toContainText("deleted items can't be restored");
  const trash = page.getByRole("checkbox", { name: "Use recycle bin if possible" });
  await expect(trash).not.toBeChecked();
  await expect(trash).toBeDisabled();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect.poll(async () => (await harness(page)).calls.find((c) => c.params?.cmd === "execute_actions")?.params?.args)
    .toMatchObject({ actions: [{ op: "delete", to: "/left/pair.txt" }], useTrash: false });
  await page.keyboard.press("F2");
  await expect(page.locator(".modal")).toContainText("Rename");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect((await harness(page)).calls.filter((c) => c.params?.cmd === "execute_actions")).toHaveLength(1);
});

test("Folder Sync plans in the host and runs the plan as file operations where the host allows it", async ({ page }) => {
  await openFolder(page, { capabilities: { desktop: false, revealInOS: false, restricted: false, folderOps: { ...DISK, sync: true } } });
  const row = page.locator(".frow").first();
  const box = (await row.boundingBox())!;
  await row.click({ button: "right", position: { x: 10, y: box.height / 2 } });
  await page.locator(".ctx-menu").getByText("Synchronize", { exact: true }).hover();
  await expect(page.getByText("Mirror to Right…", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "⇆ Sync…" }).click();
  const modal = page.locator(".modal");
  await expect(modal).toContainText("Folder Sync");
  await expect(modal.locator(".sync-plan tbody tr")).toHaveCount(1);
  await modal.getByText("Mirror to Right →").click();
  // Started with a row selected, the plan covers the selection until that is unchecked (as on the desktop).
  await expect(modal.locator(".sync-plan tbody tr")).toHaveCount(1);
  await page.getByRole("checkbox", { name: "Selected items only" }).uncheck();
  await expect(modal.locator(".sync-plan tbody tr")).toHaveCount(2);
  await expect(modal).not.toContainText("can't be restored");
  await expect(page.getByRole("checkbox", { name: "Delete to trash" })).toBeChecked();
  await page.getByRole("button", { name: "Start Sync" }).click();
  await expect.poll(async () => (await harness(page)).calls.find((c) => c.params?.cmd === "execute_actions")?.params?.args).toMatchObject({
    actions: [{ op: "copy", to: "/right/pair.txt" }, { op: "delete", to: "/right/extra.txt" }], useTrash: true,
  });
  const plans = (await harness(page)).calls.filter((c) => c.params?.cmd === "plan_sync").map((c) => (c.params?.args as { mode: string }).mode);
  expect(plans).toEqual(["update-right", "mirror-right"]);
});

test("Folder Sync without a recycle bin or kept times says so", async ({ page }) => {
  await openFolder(page, { capabilities: { desktop: false, revealInOS: false, restricted: false, folderOps: { change: true, sync: true } } });
  await page.getByRole("button", { name: "⇆ Sync…" }).click();
  const modal = page.locator(".modal");
  await modal.getByText("Mirror to Right →").click();
  await expect(modal).toContainText("deleted items can't be restored");
  await expect(modal).toContainText("Modification times aren't kept here");
  const trash = page.getByRole("checkbox", { name: "Delete to trash" });
  await expect(trash).not.toBeChecked();
  await expect(trash).toBeDisabled();
  await page.getByRole("button", { name: "Start Sync" }).click();
  await expect.poll(async () => (await harness(page)).calls.find((c) => c.params?.cmd === "execute_actions")?.params?.args).toMatchObject({ useTrash: false });
});

test("Folder Merge copies the changed versions into the output where the host allows it", async ({ page }) => {
  await openFolder(page, { merge: true, capabilities: { desktop: false, revealInOS: false, restricted: false, folderOps: { ...DISK, sync: true, merge: true } } });
  expect((await harness(page)).calls.find((c) => c.params?.cmd === "compare_folder_merge")?.params?.args).toMatchObject({ left: "/left", right: "/right", base: "/base", output: "/left" });
  await page.getByRole("button", { name: "⇣ Merge" }).click();
  // The conflict is skipped; the right change is copied into the output (the left folder).
  await expect.poll(async () => (await harness(page)).calls.find((c) => c.params?.cmd === "execute_actions")?.params?.args).toMatchObject({
    actions: [{ op: "copy", from: "/right/a.txt", to: "/left/a.txt", rel: "a.txt" }],
  });
  expect((await harness(page)).calls.some((c) => c.method === "ask")).toBe(true);
  // Merge Files opens a text merge of the three versions into the output file.
  await page.locator(".fm-row", { hasText: "c.txt" }).click();
  await page.getByRole("button", { name: "🔀 Merge Files" }).click();
  await expect.poll(async () => (await harness(page)).calls.find((c) => c.method === "openTab")?.params).toMatchObject({
    kind: "merge", paths: ["/left/c.txt", "/right/c.txt", "/base/c.txt", "/left/c.txt"],
  });
});

test("the Sessions menu lists this machine's sessions first and labels other machines' sessions", async ({ page }) => {
  const session = (id: string, name: string, savedOn?: string) =>
    ({ id, name, kind: "fmerge", paths: ["/left", "/right", "/base", "/left"], options: {}, modified: 1, saved: true, ...(savedOn ? { savedOn } : {}) });
  await openFolder(page, { merge: true, sessions: [session("1", "Alpha", "SSH: build-box"), session("2", "Gamma"), session("3", "Beta"), session("4", "Delta", "WSL: Ubuntu")] });
  await page.getByRole("button", { name: /Sessions/ }).click();
  await expect(page.locator(".ctx-menu .mi-label")).toHaveText(["Beta", "Gamma", "Alpha (SSH: build-box)", "Delta (WSL: Ubuntu)"]);
  await expect(page.locator(".ctx-menu .menu-sep")).toHaveCount(1);
});

test("Folder Merge only compares where the host can't write (Restricted Mode)", async ({ page }) => {
  await openFolder(page, { merge: true, capabilities: { desktop: false, revealInOS: false, restricted: true } });
  await expect(page.getByRole("button", { name: /Merge$|Take Left|Take Right/ })).toHaveCount(0);
  await page.locator(".fm-row", { hasText: "a.txt" }).click();
  for (const key of ["Control+m", "Control+l", "Control+r"]) await page.keyboard.press(key);
  expect((await harness(page)).calls.some((c) => c.params?.cmd === "execute_actions")).toBe(false);
  await page.locator(".fm-row", { hasText: "a.txt" }).click({ button: "right" });
  await expect(page.locator(".ctx-menu").getByText(/^(Merge|Take Left|Take Right)$/)).toHaveCount(0);
});

test("folder reports are made by the host, which also shows them; VS Code has no printer output", async ({ page }) => {
  await openFolder(page, { capabilities: { desktop: false, revealInOS: false, restricted: false, reports: true } });
  await page.getByRole("button", { name: "Session", exact: true }).click();
  await page.getByText("Folder Compare Report…", { exact: true }).click();
  const modal = page.locator(".modal");
  await expect(modal).toContainText("Folder Compare Report");
  await expect(modal.getByText("Printer", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "View in Browser" }).click();
  await expect(modal).toContainText("Report opened.");
  const calls = (await harness(page)).calls;
  expect(calls.find((c) => c.params?.cmd === "make_report")?.params?.args).toMatchObject({ request: { type: "folder", leftBase: "/left", rightBase: "/right" }, target: "browser" });
  expect(calls.some((c) => c.method === "openPath")).toBe(false);
  await page.getByRole("button", { name: "Copy to Clipboard" }).click();
  await expect.poll(async () => (await harness(page)).calls.find((c) => c.method === "clipboard.write")?.params?.text).toBe("<html><body>report</body></html>");
});

test("Save Snapshot saves a base folder's listing through the host", async ({ page }) => {
  await openFolder(page, { capabilities: { desktop: false, revealInOS: false, restricted: false, folderOps: { ...DISK, snapshots: true } } });
  await page.getByRole("button", { name: "Session", exact: true }).click();
  await page.getByText("Save Snapshot…", { exact: true }).click();
  const modal = page.locator(".modal");
  await expect(modal).toContainText("Left base folder");
  await modal.getByText("CRCs (allows content comparison against the snapshot)").click();
  await modal.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await harness(page)).calls.find((c) => c.params?.cmd === "save_snapshot")?.params?.args).toMatchObject({
    dir: "/left", out: "/out/left.ccsnap", crc: true, emptyDirs: true,
  });
  await expect(page.locator(".modal")).toHaveCount(0);
});

test("folder reload state preserves identity/options/lock and desktop launch is explicit", async ({ page }) => {
  await openFolder(page, { locked: true });
  await expect.poll(async () => (await harness(page)).states.length).toBeGreaterThan(0);
  const states = (await harness(page)).states;
  expect(states.at(-1)).toMatchObject({
    kind: "folder", paths: ["/left", "/right"], readOnly: [true, true],
    sessionId: "restored-id", sessionName: "Saved Folder", locked: true,
    options: { folder: { criteria: "timesize" }, comparisonPresets: { activePresetId: expect.any(String), pinnedPresetIds: expect.any(Array) } },
  });
  expect(states.at(-1)).not.toHaveProperty("restore");
  expect(states.at(-1)).not.toHaveProperty("output");
  await page.getByRole("button", { name: "Session", exact: true }).click();
  await page.getByText("Session Settings…", { exact: true }).click();
  await expect(page.getByRole("option", { name: "Also update saved session" })).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Open in Desktop App" }).click();
  expect((await harness(page)).calls.some((c) => c.method === "desktopFolder")).toBe(true);
});

test("Restricted Mode is noted and the desktop app and copying are only offered once the host allows them", async ({ page }) => {
  await openFolder(page, { capabilities: { desktop: false, revealInOS: false, restricted: true } });
  await expect(page.getByRole("note").filter({ hasText: "Restricted Mode" })).toContainText("Trust the workspace to save changes");
  await expect(page.getByRole("button", { name: "Open in Desktop App" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Copy/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Session", exact: true }).click();
  await expect(page.getByText("Session Settings…", { exact: true })).toBeVisible();
  await expect(page.getByText("Open Folder Comparison in Desktop App")).toHaveCount(0);
  await page.keyboard.press("Escape");
  // Trusting the workspace updates open panels.
  await page.evaluate(() => window.dispatchEvent(new MessageEvent("message", {
    data: { type: "event", event: "host-capabilities", payload: { desktop: true, revealInOS: true, restricted: false, folderOps: { change: true, trash: true, times: true, attributes: true, windows: false } } },
  })));
  await expect(page.getByText("Restricted Mode")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Copy/ })).toHaveCount(2);
  await page.getByRole("button", { name: "Open in Desktop App" }).click();
  expect((await harness(page)).calls.some((c) => c.method === "desktopFolder")).toBe(true);
});

test("host receipts update disk verdict repeatedly and stale/wrong-path completions are ignored", async ({ page }) => {
  await openFolder(page);
  await page.locator(".frow").dblclick();
  await expect.poll(async () => (await harness(page)).calls.filter((c) => c.method === "openTab").length).toBe(1);
  expect((await harness(page)).calls.find((c) => c.method === "openTab")?.params).toMatchObject({
    kind: "text", paths: ["/left/pair.txt", "/right/pair.txt"], origin: true, readOnly: [],
  });
  const receipt = async (status: string, paths = ["/left/pair.txt", "/right/pair.txt"]) => page.evaluate(({ status, paths }) => {
    window.dispatchEvent(new MessageEvent("message", { data: {
      type: "event", event: "folder-comparison", payload: { token: "token-1", receipt: { paths, result: { status } } },
    } }));
  }, { status, paths });
  await receipt("same", ["/wrong", "/right/pair.txt"]);
  await expect(page.locator(".frow .fstatus")).toHaveText("≠");
  await receipt("same");
  await expect(page.locator(".frow .fstatus")).toHaveText("=");
  await receipt("similar");
  await expect(page.locator(".frow .fstatus")).toHaveText("≈");
  await page.keyboard.press("F5");
  await expect(page.locator(".frow .fstatus")).toHaveText("≠");
  await receipt("same");
  await expect(page.locator(".frow .fstatus")).toHaveText("≠");
});

test("an early child completion is retained while its openTab response resolves", async ({ page }) => {
  await openFolder(page, { earlyReceipt: true });
  await page.locator(".frow").dblclick();
  await expect(page.locator(".frow .fstatus")).toHaveText("=");
  await page.evaluate(() => window.dispatchEvent(new MessageEvent("message", { data: {
    type: "event", event: "folder-origin-disposed", payload: { token: "token-1" },
  } })));
  await page.evaluate(() => window.dispatchEvent(new MessageEvent("message", { data: {
    type: "event", event: "folder-comparison",
    payload: { token: "token-1", receipt: { paths: ["/left/pair.txt", "/right/pair.txt"], result: { status: "diff" } } },
  } })));
  await expect(page.locator(".frow .fstatus")).toHaveText("=");
});

test("child open and named-session persistence errors are surfaced without success", async ({ page }) => {
  await openFolder(page, { failOpen: true, failSave: true });
  await page.locator(".frow").dblclick();
  await expect(page.getByRole("alert")).toContainText("Child panel unavailable");
  await page.getByRole("button", { name: "★ Save Session", exact: true }).click();
  await expect.poll(async () => (await harness(page)).calls.filter((c) => c.method === "message").length).toBeGreaterThan(1);
  expect((await harness(page)).calls.filter((c) => c.method === "message").map((c) => c.params?.message)).toContain("Storage unavailable");
  await expect(page.locator(".statusbar")).not.toContainText("Saved session");
  await page.getByRole("button", { name: "Session", exact: true }).click();
  await page.getByText("Session Settings…", { exact: true }).click();
  await page.locator(".modal-foot select").selectOption("saved");
  await page.getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.locator(".modal-backdrop")).toBeVisible();
  await expect(page.locator(".modal-backdrop").getByRole("alert")).toContainText("Storage unavailable");
});

test("settings broadcasts reload the shared library without overwriting folder session choices", async ({ page }) => {
  await openFolder(page);
  await expect.poll(async () => (await harness(page)).states.length).toBeGreaterThan(0);
  const before = (await harness(page)).states.at(-1);
  const loads = (await harness(page)).calls.filter((c) => c.params?.cmd === "load_settings").length;
  await page.evaluate(() => window.dispatchEvent(new MessageEvent("message", { data: { type: "event", event: "settings-changed" } })));
  await expect.poll(async () => (await harness(page)).calls.filter((c) => c.params?.cmd === "load_settings").length).toBe(loads + 1);
  expect((await harness(page)).states.at(-1)?.options).toEqual(before?.options);
});

test("chords the panel handles never reach VS Code's keybindings; other chords still do", async ({ page }) => {
  await openFolder(page);
  await page.locator(".frow").first().click();
  // F5 refreshes and Ctrl+N/Ctrl+P find differences. This host doesn't allow folder copy (Ctrl+R), so
  // Ctrl+R stays Open Recent, and Shift+Ctrl+P always opens the Command Palette.
  for (const chord of ["F5", "Control+n", "Control+p", "Control+r", "Control+k", "Control+Shift+p"]) await page.keyboard.press(chord);
  const forwarded = (await harness(page)).forwarded.filter((k) => !/(Control|Shift)$/.test(k));
  expect(forwarded).toEqual(["Ctrl+r", "Ctrl+k", "Shift+Ctrl+p"]);
});

test("options an older desktop backend rejects are shown disabled in Session Settings", async ({ page }) => {
  await openFolder(page, { unsupported: ["respectGitignore", "detectMoves"] });
  await page.getByTitle("Edit file filters (Session Settings › Name Filters)").click();
  await page.locator(".settings-tab", { hasText: "Other Filters" }).click();
  const gitignore = page.getByRole("checkbox", { name: "Respect .gitignore files" });
  await expect(gitignore).toBeDisabled();
  await expect(gitignore).not.toBeChecked();
  await page.locator(".settings-tab", { hasText: "Comparison" }).click();
  await expect(page.getByRole("checkbox", { name: "Detect moved and renamed files" })).toBeDisabled();
});
