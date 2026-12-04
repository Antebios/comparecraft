// Integration checks for virtual workspaces and hosts without the helper, run by test/host.ts inside a
// real VS Code (desktop) extension host.
import * as vscode from "vscode";
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { statSync } from "node:fs";
import path from "node:path";
import type { TestApi } from "../src/activate";
import type { EmbeddedPanel } from "../src/embedded";
import { pathKey, type PlannedAction } from "../src/embeddedCore";
import { MemoryFileSystem } from "./memfs";

async function until<T>(what: string, check: () => T | undefined | false | Promise<T | undefined | false>, timeout = 20000): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

const opened = (api: TestApi, before: Set<EmbeddedPanel>) => until("a new panel", () => api.embedded.all.find(panel => !before.has(panel)));

/** Files and folders served by file system providers: compared in VS Code, saved through the provider. */
export async function virtualWorkspace(api: TestApi): Promise<void> {
  const memory = new MemoryFileSystem("ccmem");
  const readOnly = new MemoryFileSystem("ccro");
  const registrations = [
    vscode.workspace.registerFileSystemProvider("ccmem", memory, { isCaseSensitive: true }),
    vscode.workspace.registerFileSystemProvider("ccro", readOnly, { isCaseSensitive: true, isReadonly: true })
  ];
  try {
    const a = memory.put("/repo/a.txt", "one\ntwo\n"), b = memory.put("/repo/b.txt", "one\nthree\n");
    const before = new Set(api.embedded.all);
    await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", a, [a, b]);
    const panel = await opened(api, before);
    assert.deepEqual(panel.state.spec.paths, [a.toString(), b.toString()]);
    const invoke = (cmd: string, args: Record<string, unknown>) => panel.handle("invoke", { cmd, args });
    const loaded = await invoke("load_text", { path: a.toString() }) as { lines: string[]; readOnly: boolean };
    assert.deepEqual(loaded.lines, ["one", "two"]);
    assert.equal(loaded.readOnly, false);
    const diff = await invoke("diff_texts", { left: ["one", "two"], right: ["one", "three"], rules: {} }) as { identical: boolean };
    assert.equal(diff.identical, false);
    await invoke("save_text", { path: a.toString(), lines: ["one", "saved"], finalNewline: true });
    assert.equal(memory.text("/repo/a.txt"), "one\nsaved\n");
    // A new file is created through the provider, never overwriting an existing one.
    const created = memory.uri("/repo/new.txt").toString();
    await invoke("save_text", { path: created, lines: ["new"], finalNewline: true });
    assert.equal(memory.text("/repo/new.txt"), "new\n");
    assert.deepEqual(await panel.handle("capabilities", {}), {
      desktop: false, revealInOS: false, restricted: false, reports: true, tools: [], openInOS: false,
      folderOps: { change: false, trash: false, times: false, attributes: false, windows: false, sync: false, merge: false, snapshots: false }
    });
    assert.deepEqual(await panel.handle("dropPaths", { uris: [b.toString()] }), [b.toString()]);
    // Reports of virtual files come from local copies but name the originals.
    const report = await invoke("make_report", { request: { type: "pair", kind: "text", left: a.toString(), right: b.toString() },
      spec: { layout: "side-by-side", options: ["display-all"], outputOptions: [] }, target: "content" }) as string;
    assert.ok(report.includes(a.toString()) && report.includes(b.toString()), report.slice(0, 400));
    assert.doesNotMatch(report, /folder-copies/);
    assert.equal(api.denial("git", [a.toString()])?.reason.includes("working tree on disk"), true);
    await assert.rejects(invoke("load_text", { path: memory.uri("/repo/missing.txt").toString() }), /not found/);
    panel.panel.dispose();

    // Read-only providers show the side read-only; VS Code refuses edits.
    const ro = readOnly.put("/docs/r.txt", "fixed\n");
    const roBefore = new Set(api.embedded.all);
    await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", ro, [ro, b]);
    const roPanel = await opened(api, roBefore);
    const roLoaded = await roPanel.handle("invoke", { cmd: "load_text", args: { path: ro.toString() } }) as { readOnly: boolean };
    assert.equal(roLoaded.readOnly, true);
    await assert.rejects(roPanel.handle("invoke", { cmd: "save_text", args: { path: ro.toString(), lines: ["changed"], finalNewline: true } }), /r\.txt is read-only/);
    assert.equal(readOnly.text("/docs/r.txt"), "fixed\n");
    roPanel.panel.dispose();

    // Binary, table and picture files open the read-only views through the WebAssembly engine.
    const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const pairs = {
      hex: [memory.put("/bin/one.bin", new Uint8Array([0, 1, 2, 3])), memory.put("/bin/two.bin", new Uint8Array([0, 1, 9, 3, 4]))],
      table: [memory.put("/csv/one.csv", "id,name\n1,a\n"), memory.put("/csv/two.csv", "id,name\n1,b\n")],
      picture: [memory.put("/img/one.png", pixel), memory.put("/img/two.png", pixel)],
    };
    const expected = { hex: "hex_align", table: "compare_tables", picture: "pix_compare" } as const;
    for (const kind of ["hex", "table", "picture"] as const) {
      const viewBefore = new Set(api.embedded.all);
      await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", pairs[kind][0], pairs[kind]);
      const view = await opened(api, viewBefore);
      assert.equal(view.state.spec.kind, kind);
      await until(`the virtual ${kind} view to compare`, () => view.received.includes(expected[kind]));
      view.panel.dispose();
    }
    const hex = await api.engine.request<{ leftSize: number; rightSize: number }>("hex.align", { left: pairs.hex[0]!.toString(), right: pairs.hex[1]!.toString(), align: "complete" });
    assert.deepEqual([hex.leftSize, hex.rightSize], [4, 5]);

    // Folders are compared from read-only copies; results and child comparisons keep the original URIs.
    memory.put("/left/same.txt", "same\n");
    memory.put("/left/changed.txt", "left\n");
    memory.put("/left/only-left.txt", "x\n");
    memory.put("/right/same.txt", "same\n");
    memory.put("/right/changed.txt", "right\n");
    memory.put("/right/sub/only-right.txt", "y\n");
    const left = memory.uri("/left"), right = memory.uri("/right");
    const folderBefore = new Set(api.embedded.all);
    await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", left, [left, right]);
    const folder = await opened(api, folderBefore);
    assert.equal(folder.state.spec.kind, "folder");
    const result = await folder.handle("invoke", { cmd: "compare_folders", args: { left: left.toString(), right: right.toString(), options: { criteria: "rules" } } }) as {
      root: { children?: { name: string; status: string }[] }; summary: { same: number; diff: number; leftOnly: number; rightOnly: number };
    };
    const statuses = Object.fromEntries((result.root.children ?? []).map(child => [child.name, child.status]));
    assert.equal(statuses["same.txt"], "same");
    assert.equal(statuses["changed.txt"], "diff");
    assert.equal(statuses["only-left.txt"], "left");
    assert.equal(statuses.sub, "right");
    memory.put("/right/changed.txt", "left\n");
    const items = await folder.handle("invoke", { cmd: "compare_items", args: { left: left.toString(), right: right.toString(), rels: ["changed.txt"], options: { criteria: "rules" } } }) as ({ status: string } | null)[];
    assert.equal(items[0]?.status, "same", "item refreshes copy the current provider contents");
    // File operations go through the provider: no trash (VS Code asks first), no times or permissions.
    assert.deepEqual((await folder.handle("capabilities", {}) as { folderOps: unknown }).folderOps, { change: true, trash: false, times: false, attributes: false, windows: false, sync: true, merge: true, snapshots: true });
    memory.put("/left/tree/a.txt", "a\n");
    memory.put("/right/tree/keep.txt", "keep\n");
    memory.put("/left/move.txt", "move\n");
    const folderInvoke = (cmd: string, args: Record<string, unknown>) => folder.handle("invoke", { cmd, args });
    const action = (op: string, fields: Record<string, unknown>) => ({ op, rel: "x", dir: false, size: 0, ...fields });
    const at = (file: string) => memory.uri(file).toString();
    const results = await folderInvoke("execute_actions", { actions: [
      action("copy", { from: at("/left/only-left.txt"), to: at("/right/only-left.txt") }),
      action("copy", { from: at("/left/tree"), to: at("/right/tree") }),
      action("move", { from: at("/left/move.txt"), to: at("/right/moved.txt") }),
      action("rename", { from: at("/right/only-left.txt"), to: at("/right/renamed.txt") }),
      action("mkdir", { to: at("/right/new-folder") }),
      action("touch", { to: at("/right/renamed.txt"), time: 0 })
    ], useTrash: true }) as { ok: boolean; error?: string }[];
    assert.deepEqual(results.map(result => result.ok), [true, true, true, true, true, false], JSON.stringify(results));
    assert.match(results[5]!.error ?? "", /modification times isn't available/);
    assert.equal(memory.text("/right/renamed.txt"), "x\n");
    assert.equal(memory.text("/right/tree/a.txt"), "a\n");
    assert.equal(memory.text("/right/tree/keep.txt"), "keep\n", "copied folders merge");
    assert.equal(memory.text("/right/moved.txt"), "move\n");
    await assert.rejects(Promise.resolve(vscode.workspace.fs.stat(memory.uri("/left/move.txt"))));
    assert.equal((await vscode.workspace.fs.stat(memory.uri("/right/new-folder"))).type, vscode.FileType.Directory);
    const host = api.embedded.host as { confirm: (message: string, detail: string | undefined, buttons: readonly string[]) => Promise<string | undefined> };
    const confirm = host.confirm;
    const asked: string[] = [];
    try {
      host.confirm = async message => { asked.push(message); return undefined; };
      const kept = await folderInvoke("execute_actions", { actions: [action("delete", { to: at("/right/renamed.txt") })], useTrash: true }) as { ok: boolean; error?: string }[];
      assert.match(kept[0]?.error ?? "", /wasn't deleted: it can't be moved to a recycle bin/);
      assert.equal(memory.text("/right/renamed.txt"), "x\n", "nothing is deleted without an answer");
      host.confirm = async message => { asked.push(message); return "Delete Permanently"; };
      const deleted = await folderInvoke("execute_actions", { actions: [action("delete", { to: at("/right/renamed.txt") })], useTrash: true }) as { ok: boolean }[];
      assert.equal(deleted[0]?.ok, true);
      assert.deepEqual(asked, ["renamed.txt can't be moved to a recycle bin here. Delete it permanently?", "renamed.txt can't be moved to a recycle bin here. Delete it permanently?"]);
      await assert.rejects(Promise.resolve(vscode.workspace.fs.stat(memory.uri("/right/renamed.txt"))));
    } finally {
      host.confirm = confirm;
    }
    type Item = { rel: string; status: string; children?: Item[] };
    // Overlapping comparisons (a refresh while one runs) take turns with the panel's copies.
    const rescans = await Promise.all([1, 2].map(() =>
      folder.handle("invoke", { cmd: "compare_folders", args: { left: left.toString(), right: right.toString(), options: { criteria: "rules" } } }) as Promise<{ root: Item }>));
    const flat = (item: Item): [string, string][] => (item.children ?? []).flatMap(child => [[child.rel, child.status] as [string, string], ...flat(child)]);
    for (const rescan of rescans) {
      const after = Object.fromEntries(flat(rescan.root));
      assert.deepEqual([after["tree/a.txt"], after["tree/keep.txt"], after["moved.txt"], after["only-left.txt"]], ["same", "right", "right", "left"],
        "the rescan copies the provider's current folders");
    }
    // Folder Sync plans on the copies; the plan names the provider's items and runs through the provider.
    const plan = await folderInvoke("plan_sync", { left: left.toString(), right: right.toString(), mode: "update-right", options: { criteria: "rules" } }) as PlannedAction[];
    assert.deepEqual(plan.map(action => [action.op, action.rel, pathKey(action.from ?? ""), pathKey(action.to)]),
      [["copy", "only-left.txt", pathKey(at("/left/only-left.txt")), pathKey(at("/right/only-left.txt"))]]);
    const synced = await folderInvoke("execute_actions", { actions: plan, useTrash: true }) as { ok: boolean }[];
    assert.ok(synced.every(result => result.ok), JSON.stringify(synced));
    assert.equal(memory.text("/right/only-left.txt"), "x\n");
    // Folder Merge reads the left, right, base and output folders from copies as well.
    memory.put("/base/same.txt", "same\n");
    memory.put("/base/changed.txt", "old\n");
    const mergeBefore = new Set(api.embedded.all);
    await vscode.commands.executeCommand("comparecraft.mergeFolders", left, [left, right]);
    const merge = await opened(api, mergeBefore);
    type Merge = { items: { rel: string; status: string; output?: unknown }[] };
    const compareMerge = (output: string) => merge.handle("invoke", { cmd: "compare_folder_merge", args: {
      left: left.toString(), right: right.toString(), base: memory.uri("/base").toString(), output, options: { criteria: "binary" }
    } }) as Promise<Merge>;
    const merged = await compareMerge(right.toString());
    const item = (result: Merge, rel: string) => result.items.find(entry => entry.rel === rel);
    assert.deepEqual([item(merged, "same.txt")?.status, item(merged, "changed.txt")?.status], ["same", "both"]);
    assert.ok(item(merged, "same.txt")?.output, "the output is the right folder's copy");
    assert.ok((await compareMerge(memory.uri("/merged").toString())).items.every(entry => !entry.output), "a new output folder has no files");
    merge.panel.dispose();
    // Snapshots of virtual folders are taken from a copy of their own and record the folder itself.
    const snapshot = await api.embedded.snapshot(left.toString(), false, true, null);
    const parsed = JSON.parse(snapshot.text) as { root: string; entries: { rel: string }[] };
    assert.equal(parsed.root, left.toString());
    assert.ok(parsed.entries.some(entry => entry.rel === "same.txt") && snapshot.count === parsed.entries.length);
    const child = await folder.handle("openTab", { kind: "text", paths: [memory.uri("/left/changed.txt").toString(), memory.uri("/right/changed.txt").toString()], titles: [], readOnly: [], options: {}, origin: true }) as { originToken: string };
    assert.ok(child.originToken);
    const copies = path.join(api.embedded.context.globalStorageUri.fsPath, "folder-copies");
    const leftover = async () => (await readdir(copies)).filter(entry => entry.startsWith(`${process.pid}-`));
    // On failure, name the copies left and the panels' latest webview requests.
    const released = (what: string, panels: EmbeddedPanel[]) => until(what, async () => (await leftover()).length === 0 || undefined).catch(async (error: Error) =>
      assert.fail(`${error.message}. Left: ${(await leftover()).join(", ")}. Requests: ${panels.map(item => item.received.slice(-8).join(" ")).join(" | ")}`));
    assert.ok((await leftover()).length > 0, "the panel owns folder copies");
    folder.panel.dispose();
    await released("folder copies to be released", [folder, merge]);
    for (const panel of api.embedded.all.filter(item => !folderBefore.has(item))) panel.panel.dispose();
    // A comparison that reaches its copies after the panel closed is cancelled instead of copying the folders again.
    const closingBefore = new Set(api.embedded.all);
    await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", left, [left, right]);
    const closing = await opened(api, closingBefore);
    const compare = () => closing.handle("invoke", { cmd: "compare_folders", args: { left: left.toString(), right: right.toString(), options: { criteria: "rules" } } });
    const pending = [compare(), compare()];
    closing.panel.dispose();
    for (const outcome of await Promise.allSettled(pending)) {
      assert.match(outcome.status === "rejected" ? String(outcome.reason) : "compared", /was cancelled/);
    }
    await released("a closed panel's folder copies to be released", [closing]);
    console.log("PASS: virtual workspaces compare and save through the provider, honor read-only providers, open hex/table/picture views via WebAssembly, compare folders from copies that are removed when their panel closes (also mid-comparison), copy, move, rename, create, sync, merge and snapshot them, and (after asking) delete through the provider.");
  } finally {
    for (const registration of registrations) registration.dispose();
  }
}

/** Without any helper, comparisons use the WebAssembly engine and folder comparison explains what's missing. */
export async function withoutHelper(api: TestApi, directory: string, desktopPath: string): Promise<void> {
  const config = vscode.workspace.getConfiguration("comparecraft");
  const helper = config.get<string>("backendPath");
  // The desktop executable is Node here, so no helper sits next to it.
  await config.update("backendPath", undefined, vscode.ConfigurationTarget.Global);
  await config.update("desktopPath", desktopPath, vscode.ConfigurationTarget.Global);
  try {
    const check = await vscode.commands.executeCommand<{ engine: string; version: string } | undefined>("comparecraft.checkBackend");
    assert.equal(check?.engine, "wasm");
    const a = vscode.Uri.file(path.join(directory, "wasm-a.txt")), b = vscode.Uri.file(path.join(directory, "wasm-b.txt"));
    await vscode.workspace.fs.writeFile(a, new TextEncoder().encode("alpha\nbeta\n"));
    await vscode.workspace.fs.writeFile(b, new TextEncoder().encode("alpha\ngamma\n"));
    const before = new Set(api.embedded.all);
    await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", a, [a, b]);
    const panel = await opened(api, before);
    await until("the WebAssembly diff", () => panel.received.includes("diff_texts"));
    const diff = await panel.handle("invoke", { cmd: "diff_texts", args: { left: ["alpha", "beta"], right: ["alpha", "gamma"], rules: {} } }) as { identical: boolean };
    assert.equal(diff.identical, false);
    // Reports too: the WebAssembly engine reports on the files' contents, with this computer's local times.
    const report = await panel.handle("invoke", { cmd: "make_report", args: {
      request: { type: "pair", kind: "text", left: a.fsPath, right: b.fsPath },
      spec: { layout: "patch", options: ["patch-unified"], title: null, outputOptions: [], css: null }, target: "content"
    } }) as string;
    const time = (file: string) => {
      const t = new Date(statSync(file).mtimeMs);
      const two = (n: number) => String(n).padStart(2, "0");
      return `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())} ${two(t.getHours())}:${two(t.getMinutes())}:${two(t.getSeconds())}`;
    };
    assert.ok(report.includes(`--- ${a.fsPath}\t${time(a.fsPath)}`) && report.includes("+gamma"), report);
    panel.panel.dispose();
    // Folders are listed and compared by the WebAssembly engine; file operations still use the disk.
    const left = path.join(directory, "wasm-left"), right = path.join(directory, "wasm-right");
    await mkdir(path.join(left, "sub"), { recursive: true });
    await mkdir(right, { recursive: true });
    await writeFile(path.join(left, "same.txt"), "same\n");
    await writeFile(path.join(right, "same.txt"), "same\n");
    await writeFile(path.join(left, "sub", "only.txt"), "x\n");
    const folderBefore = new Set(api.embedded.all);
    await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", vscode.Uri.file(left), [vscode.Uri.file(left), vscode.Uri.file(right)]);
    const folder = await opened(api, folderBefore);
    type Tree = { rel: string; status: string; children?: Tree[] };
    const statuses = (tree: Tree): string[] => (tree.children ?? []).flatMap(child => [`${child.rel} ${child.status}`, ...statuses(child)]);
    const compare = async () => statuses((await folder.handle("invoke", { cmd: "compare_folders", args: { left, right, options: { criteria: "crc" } } }) as { root: Tree }).root).sort();
    assert.deepEqual(await compare(), ["same.txt same", "sub left", "sub/only.txt left"]);
    const copied = await folder.handle("invoke", { cmd: "execute_actions", args: {
      actions: [{ op: "copy", from: path.join(left, "sub"), to: path.join(right, "sub"), rel: "sub", dir: true, size: 2 }], useTrash: false
    } }) as { ok: boolean }[];
    assert.equal(copied[0]?.ok, true);
    assert.equal(await readFile(path.join(right, "sub", "only.txt"), "utf8"), "x\n");
    assert.deepEqual(await compare(), ["same.txt same", "sub same", "sub/only.txt same"]);
    assert.deepEqual((await folder.handle("folderSupport", {}) as { unsupported: string[] }).unsupported, ["respectGitignore", "detectMoves"]);
    folder.panel.dispose();
    console.log("PASS: without a helper, Check Embedded Backend reports the WebAssembly engine, and text and folder comparisons, reports and folder copies work.");
  } finally {
    await config.update("backendPath", helper, vscode.ConfigurationTarget.Global);
  }
}
