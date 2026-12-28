import * as vscode from "vscode";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile, realpath, rm, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { hostname } from "node:os";
import type { TestApi } from "../src/activate";
import type { EmbeddedPanel, EmbeddedPanels, FolderStorage } from "../src/embedded";
import { pathKey, type PlannedAction } from "../src/embeddedCore";
import { virtualWorkspace, withoutHelper } from "./environments";

/** Records the outcome for the runner, which stops VS Code if it hangs on shutdown (scripts/run-host-tests.cjs). */
export async function run(): Promise<void> {
  const record = (value: string) => (process.env.COMPARECRAFT_TEST_RESULT ? writeFile(process.env.COMPARECRAFT_TEST_RESULT, value) : Promise.resolve());
  try {
    await runChecks();
  } catch (error) {
    await record("fail");
    throw error;
  }
  await record("pass");
}

async function runChecks(): Promise<void> {
  const directory = process.env.COMPARECRAFT_TEST_DIRECTORY;
  const node = process.env.COMPARECRAFT_TEST_NODE;
  assert.ok(directory && node, "Integration runner must provide an isolated directory and Node executable");
  const extension = vscode.extensions.all.find(
    (candidate) => candidate.packageJSON.name === "comparecraft",
  );
  assert.ok(extension, "Development extension must be installed");
  await extension.activate();
  const commands = await vscode.commands.getCommands(true);
  const expectedCommands = [
    "compareSelected", "compareSelectedDesktop", "compareSelectedEmbedded",
    "selectLeft", "compareWithLeft", "clearLeft", "compareFileWith", "compareFolderWith",
    "compareParentFolderWith", "openDesktop", "locateDesktop",
    "openSavedFolderSession", "syncFolders", "mergeFolders", "saveReport", "saveFolderSnapshot",
    "compareWithSaved", "compareWithClipboard", "selectLeftText", "compareTextWithLeft", "compareActiveDiff",
    "gitCompareHead", "gitCompareIndex", "gitCompareHeadIndex", "gitCompareRevision",
    "gitResolveConflict", "gitResolveConflictEmbedded", "gitStageResolved", "configureGitTools", "removeGitTools", "checkBackend"
  ];
  for (const id of expectedCommands) assert.ok(commands.includes(`comparecraft.${id}`), `Registered command: ${id}`);
  assert.equal(vscode.workspace.isTrusted, true);
  const config = vscode.workspace.getConfiguration("comparecraft");
  assert.equal(config.get("defaultMode"), "embedded");
  await config.update("defaultMode", "desktop", vscode.ConfigurationTarget.Global);
  await config.update("desktopPath", node, vscode.ConfigurationTarget.Global);

  const output = path.join(directory, "launched.json");
  const left = path.join(directory, "left with spaces.cjs");
  const right = path.join(directory, "-right with spaces.txt");
  const leftFolder = path.join(directory, "left folder");
  const rightFolder = path.join(directory, "right folder");
  const launcher = `require("fs").writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2)))`;
  await writeFile(left, launcher);
  await writeFile(right, "right");
  await mkdir(leftFolder);
  await mkdir(rightFolder);
  await writeFile(path.join(leftFolder, "index.js"), launcher);

  async function verifyLaunch(command: string, args: unknown[], expected: string): Promise<void> {
    await writeFile(output, "null");
    await vscode.commands.executeCommand(command, ...args);
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      // The launcher truncates the file before writing it, so an empty or partial read means "not yet".
      const text = await readFile(output, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "EBUSY" || error.code === "EPERM" || error.code === "ENOENT") return "";
        throw error;
      });
      let launched: unknown = null;
      try {
        launched = JSON.parse(text);
      } catch {
        // Still being written.
      }
      if (launched !== null) {
        assert.deepEqual(launched, [await realpath(expected)]);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.fail(`No process output from ${command}`);
  }

  try {
    const l = vscode.Uri.file(left), r = vscode.Uri.file(right);
    await verifyLaunch("comparecraft.compareSelectedDesktop", [l, [l, r]], right);
    await vscode.commands.executeCommand("comparecraft.selectLeft", l);
    await verifyLaunch("comparecraft.compareWithLeft", [r], right);

    const lf = vscode.Uri.file(leftFolder), rf = vscode.Uri.file(rightFolder);
    await vscode.commands.executeCommand("comparecraft.selectLeft", lf);
    await verifyLaunch("comparecraft.compareWithLeft", [rf], rightFolder);
    await verifyLaunch("comparecraft.compareWithLeft", [r], right);
    await verifyLaunch("comparecraft.compareSelected", [lf, [lf, rf]], rightFolder);
    await vscode.commands.executeCommand("comparecraft.clearLeft");
    console.log(`PASS: actual VS Code activation, ${expectedCommands.length} registered commands, Explorer multi-selection, file/folder launches, independent left selections, default desktop dispatch and clear.`);

    // The helper is configured (COMPARECRAFT_TEST_BACKEND), bundled with a platform package
    // (COMPARECRAFT_TEST_BUNDLED=1), or absent (universal package: WebAssembly engine only).
    const configured = process.env.COMPARECRAFT_TEST_BACKEND;
    const bundled = process.env.COMPARECRAFT_TEST_BUNDLED === "1";
    const helper = configured ?? (bundled ? path.join(extension.extensionPath, "bin", process.platform === "win32" ? "comparecraft-backend.exe" : "comparecraft-backend") : undefined);
    if (helper) {
      if (configured) await config.update("backendPath", configured, vscode.ConfigurationTarget.Global);
      const result = await vscode.commands.executeCommand<{ engine: string; executable: string; version: string; protocolVersion: number } | undefined>("comparecraft.checkBackend");
      assert.ok(result, `Check Embedded Backend failed for ${helper}; see the CompareCraft output channel`);
      assert.equal(result.engine, "helper");
      assert.equal(await realpath(result.executable), await realpath(helper));
      assert.equal(result.protocolVersion, 1);
      console.log(`PASS: Check Embedded Backend started ${configured ? helper : `the bundled helper ${helper}`} (version ${result.version}) and completed a sample comparison.`);
      await embeddedPanels(extension.exports as TestApi, directory, node, bundled && !configured);
    } else {
      await withoutHelper(extension.exports as TestApi, directory, node);
      console.log("SKIP: helper-based embedded panel checks (set COMPARECRAFT_BACKEND to a helper executable).");
    }
  } finally {
    await config.update("backendPath", undefined, vscode.ConfigurationTarget.Global);
    await config.update("desktopPath", undefined, vscode.ConfigurationTarget.Global);
    await config.update("defaultMode", undefined, vscode.ConfigurationTarget.Global);
  }
}

async function until<T>(what: string, check: () => T | undefined | false | Promise<T | undefined | false>, timeout = 20000): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

async function readText(file: string): Promise<string> {
  return until(`a readable ${path.basename(file)}`, () => readFile(file, "utf8").then(text => ({ text }), (error: NodeJS.ErrnoException) => {
    if (error.code === "EBUSY" || error.code === "EPERM") return undefined;
    throw error;
  }), 10000).then(result => result.text);
}

/** Binary, picture and table pairs open their read-only views; a patch file opens the patch view. */
async function fileViews(panels: EmbeddedPanels, directory: string): Promise<void> {
  const write = async (name: string, data: string | Buffer) => {
    const file = path.join(directory, name);
    await writeFile(file, data);
    return file;
  };
  const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const pairs = {
    hex: [await write("one.bin", Buffer.from([0, 1, 2, 3, 0, 255])), await write("two.bin", Buffer.from([0, 1, 9, 3, 0]))],
    picture: [await write("one.png", Buffer.from(pixel, "base64")), await write("two.png", Buffer.from(pixel, "base64"))],
    table: [await write("one.csv", "id,name\n1,a\n2,b\n"), await write("two.csv", "id,name\n1,a\n2,c\n")],
  } as const;
  const expected = { hex: "hex_align", picture: "pix_compare", table: "compare_tables" } as const;
  const opened = (before: Set<unknown>) => until("a new panel", () => panels.all.find(item => !before.has(item)));
  for (const kind of ["hex", "picture", "table"] as const) {
    const before = new Set(panels.all);
    await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", vscode.Uri.file(pairs[kind][0]), pairs[kind].map(file => vscode.Uri.file(file)));
    const panel = await opened(before);
    assert.equal(panel.state.spec.kind, kind);
    await until(`the ${kind} view to compare`, () => panel.received.includes(expected[kind]), 20000)
      .catch(error => { console.log(JSON.stringify({ kind, received: panel.received })); throw error; });
    assert.ok(panel.panel.title.startsWith(`${kind[0]!.toUpperCase()}${kind.slice(1)}: `), panel.panel.title);
    panel.panel.dispose();
  }
  const panel = panels.open({ kind: "patch", paths: [await write("fix.patch", "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n")], titles: [], readOnly: [true], options: {} });
  await until("the patch view to load its file", () => panel.received.includes("load_text"));
  assert.equal(panel.panel.title, "Patch: fix.patch");
  const view = (cmd: string, args: Record<string, unknown>) => panel.handle("invoke", { cmd, args });
  assert.deepEqual([...Buffer.from(await view("read_bytes", { path: pairs.hex[0], offset: 4, len: 10 }) as string, "base64")], [0, 255]);
  assert.match((await view("read_data_url", { path: pairs.picture[0] }) as { url: string }).url, /^data:image\/png;base64,/);
  await assert.rejects(view("read_bytes", { path: pairs.hex[0], offset: -1, len: 1 }), /Invalid offset/);
  await assert.rejects(view("hex_align", { left: "relative.bin", right: pairs.hex[1] }), /must be absolute/);
  await panel.handle("openTab", { kind: "edit", paths: [pairs.table[0]] });
  await until("Text Edit to open VS Code's editor", () => vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase() === pairs.table[0].toLowerCase() || undefined);
  panel.panel.dispose();
  console.log("PASS: binary, picture and table pairs open read-only hex/picture/table views; patch files, byte reads, data URLs and Text Edit (VS Code editor) work.");
}

async function embeddedPanels(api: TestApi, tempDirectory: string, node: string, bundled: boolean): Promise<void> {
  assert.ok(api?.embedded, "Test-mode activation exposes embedded panels");
  const directory = await realpath(tempDirectory);
  const panels = api.embedded;
  const a = path.join(directory, "embedded a.txt"), b = path.join(directory, "embedded b.txt");
  await writeFile(a, "one\ntwo\n");
  await writeFile(b, "one\nTWO\n");

  // A real webview loads the bundle under the CSP, loads both sides, and diffs through the helper.
  await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", vscode.Uri.file(a), [vscode.Uri.file(a), vscode.Uri.file(b)]);
  const panel = await until("an embedded panel", () => panels.all[0]);
  await until("the webview to load both sides and diff them", () =>
    panel.received.filter(item => item === "load_text").length >= 2 && panel.received.includes("diff_texts"));
  assert.deepEqual(panel.received.slice(0, 1), ["init"]);
  const realB = await realpath(b);
  await until("webview state", () => panel.state.spec.paths.length === 2 && pathKey(panel.state.spec.paths[1]!) === pathKey(realB))
    .catch(error => { console.log(JSON.stringify({ b: realB, state: panel.state, received: panel.received })); throw error; });
  assert.equal(panel.panel.title, "embedded a.txt ↔ embedded b.txt");

  const openInDesktop = panels.host.openInDesktop;
  const desktopCalls: unknown[][] = [];
  panels.host.openInDesktop = async (...args) => { desktopCalls.push(args); };
  const restored = panels.open({
    paths: [a, b], titles: [], readOnly: [], options: {}, restore: [["unsaved"], null],
  });
  const revision = panels.open({
    paths: ["", b], titles: ["HEAD", null], readOnly: [true, false], options: { content: [["revision"], null] },
  });
  try {
    await panel.handle("desktopSession", { paths: ["ignored"], kind: "ignored" });
    assert.equal(desktopCalls.length, 1);
    assert.equal(desktopCalls[0]![0], "text");
    assert.deepEqual(desktopCalls[0]![1], panel.state.spec.paths);
    assert.deepEqual(desktopCalls[0]![3], panel.state.spec);
    await assert.rejects(restored.handle("desktopSession", {}), /Save the changes/);
    await assert.rejects(revision.handle("desktopSession", {}), /Save each comparison side/);
    assert.equal(desktopCalls.length, 1, "unsaved or revision-only sides never launch");
  } finally {
    panels.host.openInDesktop = openInDesktop;
    restored.panel.dispose();
    revision.panel.dispose();
  }
  console.log("PASS: current-session desktop launch uses host-owned paths and metadata and refuses unsaved or revision-only sides.");

  // Concurrent panels are independent.
  await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", vscode.Uri.file(b), [vscode.Uri.file(b), vscode.Uri.file(a)]);
  const second = await until("a second panel", () => panels.count === 2 && panels.all.find(item => item !== panel));
  await until("the second webview to load", () => second.received.includes("diff_texts"));
  console.log("PASS: two concurrent embedded panels loaded the webview bundle, both files, and helper diffs.");

  // The embedded UI has no Options dialog, so the default word wrap follows VS Code's editor.wordWrap.
  const editorConfig = () => vscode.workspace.getConfiguration("editor");
  const wraps = async () => (await panel.handle("invoke", { cmd: "load_settings", args: {} }) as { textWordWrap: boolean }).textWordWrap;
  const settingsLoads = () => panel.received.filter(item => item === "load_settings").length;
  try {
    await editorConfig().update("wordWrap", "off", vscode.ConfigurationTarget.Global);
    assert.equal(await wraps(), false);
    const loads = settingsLoads();
    await editorConfig().update("wordWrap", "bounded", vscode.ConfigurationTarget.Global);
    assert.equal(await wraps(), true);
    await until("the webview to reload settings after editor.wordWrap changed", () => settingsLoads() > loads);
  } finally {
    await editorConfig().update("wordWrap", undefined, vscode.ConfigurationTarget.Global);
  }
  console.log("PASS: the embedded default word wrap follows editor.wordWrap and open panels reload it when it changes.");

  // Guarded writes through VS Code documents. `c` is not shown by the view, so it never reloads it.
  const c = path.join(directory, "embedded c.txt");
  await writeFile(c, "alpha\r\nbeta\r\n");
  const invoke = (cmd: string, args: Record<string, unknown>) => panel.handle("invoke", { cmd, args });
  const textSession = { id: "text-session", name: "Saved text comparison", kind: "text", paths: [a, b],
    options: {}, modified: Date.now(), saved: true };
  await invoke("save_session", { session: textSession });
  assert.deepEqual(await invoke("find_session", { name: textSession.name.toUpperCase() }), textSession);
  assert.ok((await invoke("list_sessions", {}) as typeof textSession[]).some(session => session.id === textSession.id));
  assert.equal(panels.folderSessions().some(session => session.id === textSession.id), false);
  // Sessions record the machine they were saved on; a remote's session of the same name stays its own.
  const SESSIONS = "comparecraft.embeddedSessions";
  const stored = panels.globalState.get<{ id: string; machine?: unknown }[]>(SESSIONS) ?? [];
  assert.deepEqual(stored.find(session => session.id === textSession.id)?.machine, { host: hostname() });
  const remote = { ...textSession, id: "ssh-session", paths: ["/srv/a.txt", "/srv/b.txt"], machine: { remote: "ssh-remote", host: "build-box" } };
  await panels.globalState.update(SESSIONS, [...stored, remote]);
  const listed = await invoke("list_sessions", {}) as { id: string; savedOn?: string }[];
  assert.deepEqual(listed.filter(session => [textSession.id, remote.id].includes(session.id)).map(session => [session.id, session.savedOn]),
    [[textSession.id, undefined], [remote.id, "SSH: build-box"]]);
  assert.deepEqual(await invoke("find_session", { name: textSession.name }), textSession);
  await invoke("save_session", { session: { ...textSession, modified: Date.now() + 1 } });
  assert.ok(panels.globalState.get<{ id: string }[]>(SESSIONS)?.some(session => session.id === remote.id));
  await invoke("delete_session", { id: remote.id });
  await invoke("delete_session", { id: textSession.id });
  assert.equal(await invoke("find_session", { name: textSession.name }), null);
  console.log("PASS: existing embedded text sessions save, find, list and delete independently of folder sessions, and per machine.");

  // VS Code shows an older copy of an extension's global state for a moment after two updates 100-200 ms apart,
  // and an update made in that moment stores the older copy for good. The extension reads and keeps its own writes.
  const raw = panels.context.globalState;
  const [keyA, keyB, keyC] = ["comparecraft.test.keyA", "comparecraft.test.keyB", "comparecraft.test.keyC"];
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  let wentBack = 0;
  try {
    for (const round of [1, 2, 3]) {
      await panels.globalState.update(keyA, round);
      await pause(150);
      await panels.globalState.update(keyB, round);
      for (const start = Date.now(); Date.now() - start < 400; await pause(2)) {
        assert.equal(panels.globalState.get(keyB), round, "a value just written is read back");
        if (raw.get(keyB) !== round) {
          wentBack++;
          await panels.globalState.update(keyC, round);
          break;
        }
      }
      await pause(1000);
      assert.deepEqual([raw.get(keyA), raw.get(keyB)], [round, round], "VS Code keeps both writes");
    }
  } finally {
    for (const key of [keyA, keyB, keyC]) await panels.globalState.update(key, undefined);
  }
  console.log(`PASS: the extension's global state reads back its writes and keeps them when VS Code's copy goes back (it did in ${wentBack} of 3 rounds).`);
  const loaded = await invoke("load_text", { path: c }) as { lines: string[]; eol: string; finalNewline: boolean };
  assert.deepEqual([loaded.lines, loaded.eol, loaded.finalNewline], [["alpha", "beta"], "CRLF", true]);
  await invoke("save_text", { path: c, lines: ["alpha", "BETA"], finalNewline: true });
  assert.equal(await readText(c), "alpha\r\nBETA\r\n");
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(c));
  assert.equal(document.isDirty, false);

  const edit = new vscode.WorkspaceEdit();
  edit.insert(document.uri, new vscode.Position(0, 0), "edited ");
  assert.ok(await vscode.workspace.applyEdit(edit));
  await assert.rejects(invoke("save_text", { path: c, lines: ["stale"], finalNewline: true }), /changed in VS Code or on disk/);
  assert.equal(document.getText(), "edited alpha\r\nBETA\r\n");
  assert.equal(await readText(c), "alpha\r\nBETA\r\n");

  const reloaded = await invoke("load_text", { path: c }) as { lines: string[] };
  assert.deepEqual(reloaded.lines, ["edited alpha", "BETA"], "the unsaved VS Code buffer is the comparison source");
  await invoke("save_text", { path: c, lines: ["edited alpha", "BETA", "gamma"], finalNewline: true });
  assert.equal(await readText(c), "edited alpha\r\nBETA\r\ngamma\r\n");
  assert.equal(document.isDirty, false);

  await until("the external write to succeed", () => writeFile(c, "changed on disk\r\n").then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === "EBUSY" || error.code === "EPERM") return false;
    throw error;
  }), 10000);
  await until("VS Code to reload the externally changed file", () => document.getText() === "changed on disk\r\n", 10000);
  await assert.rejects(invoke("save_text", { path: c, lines: ["stale"], finalNewline: true }), /changed in VS Code or on disk/);
  assert.equal(await readText(c), "changed on disk\r\n");

  const created = path.join(directory, "embedded new.txt");
  await invoke("save_text", { path: created, lines: ["new"], finalNewline: true });
  assert.equal(await readText(created), "new\n");
  await assert.rejects(invoke("compare_folders", {}), /Invalid left folder/);
  await assert.rejects(invoke("execute_actions", { actions: [] }), /not available/);
  await assert.rejects(panel.handle("openUrl", { url: "file:///etc/passwd" }), /Refusing/);
  console.log("PASS: embedded saves go through VS Code documents, keep CRLF, use unsaved buffers, and reject stale writes after editor or disk changes.");

  // A merge panel shows three read-only sides, writes only its result file, and never replaces unsaved
  // edits made to that file in another editor (the merge view does not show that buffer).
  const result = path.join(directory, "merge result.txt");
  await writeFile(result, "<<<<<<< ours\r\nx\r\n=======\r\ny\r\n>>>>>>> theirs\r\n");
  const merge = panels.open({ kind: "merge", paths: ["", "", "", result], titles: ["Current", "Incoming", "Base", "Result"], readOnly: [true, true, true, false], options: { content: [["x"], ["y"], ["base"]] } });
  assert.equal(merge.panel.options.retainContextWhenHidden, true, "hidden panels keep merge choices and baselines");
  await until("the merge webview to load its result and merge through the helper", () => merge.received.includes("merge_texts") && merge.received.includes("load_text"));
  assert.equal(merge.panel.title, "Merge: merge result.txt");
  const mergeInvoke = (cmd: string, args: Record<string, unknown>) => merge.handle("invoke", { cmd, args });
  await assert.rejects(mergeInvoke("save_text", { path: c, lines: ["no"], finalNewline: true }), /only write its result file/);
  const resultDocument = await vscode.workspace.openTextDocument(vscode.Uri.file(result));
  const elsewhere = new vscode.WorkspaceEdit();
  elsewhere.insert(resultDocument.uri, new vscode.Position(0, 0), "typed ");
  assert.ok(await vscode.workspace.applyEdit(elsewhere));
  await assert.rejects(mergeInvoke("save_text", { path: result, lines: ["x"], finalNewline: true }), /unsaved changes in another VS Code editor/);
  // Even if the view re-reads the dirty buffer (Refresh), the merge must not replace it.
  await mergeInvoke("load_text", { path: result });
  await assert.rejects(mergeInvoke("save_text", { path: result, lines: ["x"], finalNewline: true }), /unsaved changes in another VS Code editor/);
  assert.ok(resultDocument.getText().startsWith("typed "));
  await vscode.commands.executeCommand("workbench.action.files.revert", resultDocument.uri).then(undefined, () => undefined);
  if (resultDocument.isDirty) {
    const undo = new vscode.WorkspaceEdit();
    undo.delete(resultDocument.uri, new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 6)));
    assert.ok(await vscode.workspace.applyEdit(undo));
    assert.ok(await resultDocument.save());
  }
  await mergeInvoke("load_text", { path: result });
  await mergeInvoke("save_text", { path: result, lines: ["x", "y"], finalNewline: true });
  assert.equal(await readText(result), "x\r\ny\r\n");
  merge.panel.dispose();
  console.log("PASS: embedded merge writes only its result, keeps CRLF, and refuses to replace unsaved edits from another editor.");

  await fileViews(panels, directory);
  await folderViews(panels, directory);
  await folderUi(panels, directory);
  await folderOperations(panels, directory);
  await folderSync(panels, directory);
  await folderMerge(panels, directory);
  await reports(api, directory);
  await snapshots(api, directory);
  await externalTools(api, directory, node);
  await virtualWorkspace(api);
  // A bundled helper can't be taken away; the universal package covers the WebAssembly fallback.
  if (bundled) console.log("SKIP: WebAssembly fallback (this package bundles the helper).");
  else await withoutHelper(api, directory, node);

  // Backend failures are reported to the view, not swallowed.
  const config = vscode.workspace.getConfiguration("comparecraft");
  const helper = config.get<string>("backendPath");
  await config.update("backendPath", path.join(directory, "missing-backend.exe"), vscode.ConfigurationTarget.Global);
  await assert.rejects(invoke("diff_texts", { left: ["a"], right: ["b"], rules: {} }));
  await config.update("backendPath", helper, vscode.ConfigurationTarget.Global);
  const diff = await invoke("diff_texts", { left: ["a"], right: ["b"], rules: {} }) as { identical: boolean };
  assert.equal(diff.identical, false);
  console.log("PASS: a missing backend fails the request visibly and the configured helper recovers.");

  panels.dispose();
  await until("panels to close", () => panels.count === 0);
  console.log("PASS: embedded panels closed on dispose.");
}

async function folderViews(panels: EmbeddedPanels, directory: string): Promise<void> {
  const left = path.join(directory, "embedded-folder-left"), right = path.join(directory, "embedded-folder-right");
  await mkdir(left);
  await mkdir(right);
  const a = path.join(left, "item.txt"), b = path.join(right, "item.txt");
  await writeFile(a, "same\n");
  await writeFile(b, "same\n");
  await writeFile(path.join(left, "excluded.bin"), Buffer.from([0, 1]));
  const before = new Set(panels.all);
  await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", vscode.Uri.file(left), [vscode.Uri.file(left), vscode.Uri.file(right)]);
  const parent = await until("an embedded folder panel", () => panels.all.find(panel => !before.has(panel)));
  assert.equal(parent.state.spec.kind, "folder");
  await until("folder webview to scan through the real helper", () => parent.received.includes("compare_folders"), 30000);
  assert.match(parent.panel.title, /^Folder:/);
  const invoke = (cmd: string, args: Record<string, unknown>) => parent.handle("invoke", { cmd, args });
  const options = { criteria: "size", timeToleranceSecs: 2, include: "*.txt", exclude: "", ignoreCaseNames: true, followSymlinks: false };
  const scan = await invoke("compare_folders", { left, right, options }) as { summary: { files: number; same: number } };
  assert.equal(scan.summary.files, 1);
  assert.equal(scan.summary.same, 1);
  assert.equal(await invoke("quick_compare", { left: a, right: b, mode: "binary" }), 1);

  // .gitignore handling and moved-file detection reach a helper that advertises them.
  const movesLeft = path.join(directory, "embedded-moves-left"), movesRight = path.join(directory, "embedded-moves-right");
  await mkdir(path.join(movesLeft, "old"), { recursive: true });
  await mkdir(path.join(movesLeft, "build"));
  await mkdir(path.join(movesRight, "new"), { recursive: true });
  await writeFile(path.join(movesLeft, "old", "moved.txt"), "moved contents\n");
  await writeFile(path.join(movesRight, "new", "moved.txt"), "moved contents\n");
  await writeFile(path.join(movesLeft, "build", "out.o"), "ignored\n");
  for (const side of [movesLeft, movesRight]) await writeFile(path.join(side, ".gitignore"), "build/\n");
  type Tree = { name: string; moved?: string | null; children?: Tree[] };
  const names = (node: Tree): string[] => [node.name, ...(node.children ?? []).flatMap(names)];
  const compareMoves = (options: Record<string, unknown>) => invoke("compare_folders", { left: movesLeft, right: movesRight, options }) as Promise<{ root: Tree; summary: { moved?: number } }>;
  const moves = await compareMoves({ respectGitignore: true, detectMoves: true });
  assert.equal(moves.summary.moved, 1);
  assert.ok(!names(moves.root).includes("build"), "ignored folders are left out");
  const plain = await compareMoves({ respectGitignore: false, detectMoves: false });
  assert.equal(plain.summary.moved ?? 0, 0);
  assert.ok(names(plain.root).includes("build"));
  assert.deepEqual(await parent.handle("folderSupport", {}), { unsupported: [] });
  const dropped = await parent.handle("dropPaths", { uris: [vscode.Uri.file(a).toString(), vscode.Uri.file(right).toString()] }) as string[];
  assert.deepEqual(dropped.map(pathKey), [a, right].map(pathKey));
  console.log("PASS: embedded folder comparisons pass .gitignore and moved-file options to the helper; dropped Explorer URIs become local paths.");
  const nestedLeft = path.join(left, "nested"), nestedRight = path.join(right, "nested");
  await mkdir(nestedLeft);
  await mkdir(nestedRight);
  await writeFile(path.join(nestedLeft, "item.txt"), "nested\n");
  await writeFile(path.join(nestedRight, "item.txt"), "nested\n");
  let existing = new Set(panels.all);
  await parent.handle("openTab", { kind: "folder", paths: [nestedLeft, nestedRight], options: {} });
  const nested = await until("nested folder panel", () => panels.all.find(panel => !existing.has(panel)));
  await until("nested folder scan", () => nested.received.includes("compare_folders"));
  assert.deepEqual(nested.state.spec.paths, [nestedLeft, nestedRight]);
  nested.panel.dispose();
  existing = new Set(panels.all);
  await parent.handle("openTab", { kind: "folder", paths: [nestedLeft, ""], options: {} });
  const orphan = await until("orphan folder chooser", () => panels.all.find(panel => !existing.has(panel)));
  await until("orphan panel initialization", () => orphan.received.includes("init"));
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(orphan.received.includes("compare_folders"), false, "an empty side is a chooser, not a scan of an empty path");
  orphan.panel.dispose();
  await assert.rejects(parent.handle("openTab", { kind: "folder", paths: [a, right], options: {} }), /Not a folder/);
  for (const command of ["compare_folder_merge", "rename_item", "touch_items", "save_text"]) {
    await assert.rejects(invoke(command, {}), /not available/);
  }
  await assert.rejects(invoke("plan_sync", {}), /Invalid left folder/);
  await assert.rejects(invoke("make_report", {}), /Invalid report request/);
  await assert.rejects(invoke("save_snapshot", {}), /Invalid folder/);
  const session = { id: `test-${Date.now()}`, name: "Integration folder", kind: "folder", paths: [left, right],
    options: { comparisonPresets: { activePresetId: "builtin:all:binary", pinnedPresetIds: [] } }, modified: Date.now(), saved: true };
  await invoke("save_session", { session });
  const found = await invoke("find_session", { name: session.name.toUpperCase() }) as typeof session;
  assert.deepEqual(found.paths, session.paths);
  assert.deepEqual(found.options, session.options);
  await assert.rejects(invoke("save_session", { session: { ...session, kind: "text" } }), /Only folder/);
  await invoke("save_session", { session: { ...session, locked: true } });
  await assert.rejects(invoke("save_session", { session: { ...session, options: { changed: true } } }), /locked/);
  await assert.rejects(invoke("save_session", { session: { ...session, name: "Renamed while locked", locked: false } }), /locked/);
  await invoke("save_session", { session: { ...session, locked: false } });
  assert.equal((await invoke("find_session", { name: session.name }) as { locked?: boolean }).locked, false);
  const recent = { ...session, id: "folder-recent-one", saved: false };
  await invoke("save_session", { session: recent });
  await invoke("save_session", { session: { ...recent, id: "folder-recent-two" } });
  const listed = await invoke("list_sessions", {}) as typeof session[];
  assert.equal(listed.filter(item => !item.saved && item.paths[0] === left && item.paths[1] === right).length, 1);
  assert.ok(listed.some(item => item.saved && item.id === session.id));
  const storage = panels.context.globalState;
  const update = storage.update.bind(storage);
  storage.update = () => Promise.reject(new Error("simulated persistence failure"));
  try {
    await assert.rejects(invoke("save_session", { session }), /simulated persistence failure/);
  } finally {
    storage.update = update;
  }
  const messages: { event: string; payload: unknown }[] = [];
  const notify = parent.notify.bind(parent);
  parent.notify = (event, payload) => { messages.push({ event, payload }); notify(event, payload); };
  const opened = new Set(panels.all);
  const origin = await parent.handle("openTab", { kind: "text", paths: [a, b], titles: [], readOnly: [], options: {}, origin: true }) as { originToken: string };
  assert.ok(origin.originToken);
  const child = await until("originating text child", () => panels.all.find(panel => !opened.has(panel)));
  await until("saved-disk result delivered to parent", () => messages.find(message => message.event === "folder-comparison"), 30000);
  const first = messages.find(message => message.event === "folder-comparison")!.payload as { token: string; receipt: { result: { status: string; content?: string } } };
  assert.equal(first.token, origin.originToken);
  assert.equal(first.receipt.result.status, "same");
  assert.equal(first.receipt.result.content, "same");
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(a));
  const edit = new vscode.WorkspaceEdit();
  edit.insert(document.uri, new vscode.Position(0, 0), "unsaved ");
  assert.ok(await vscode.workspace.applyEdit(edit));
  messages.length = 0;
  await child.handle("invoke", { cmd: "load_text", args: { path: a } });
  await until("disk result after unsaved reload", () => messages.find(message => message.event === "folder-comparison"), 30000);
  const unsaved = messages.find(message => message.event === "folder-comparison")!.payload as typeof first;
  assert.equal(unsaved.receipt.result.status, "same", "unsaved text is not a disk verdict");
  messages.length = 0;
  assert.ok(await document.save());
  await until("saved changed verdict", () => messages.find(message => message.event === "folder-comparison" &&
    (message.payload as typeof first).receipt.result.content === "different"), 30000);
  await assert.rejects(parent.handle("openTab", { kind: "text", paths: [a, path.join(directory, "elsewhere.txt")], options: {}, origin: true }), /does not belong/);
  await invoke("delete_session", { id: session.id });
  parent.panel.dispose();
  await child.handle("invoke", { cmd: "load_text", args: { path: a } });
  child.panel.dispose();
  console.log("PASS: embedded folder tree/filter/preset transport, read-only host gates, sessions and disk-only child results; child survives parent closure.");
}

function folderProbe(panel: EmbeddedPanel) {
  type Reply = { gutter: string; notice: boolean; summary: string; theme: string; menu: string[]; toolbar: string[]; modal: string; width: number; layout: string; body: string };
  const replies = new Map<number, Reply>();
  let id = 0;
  const listener = panel.panel.webview.onDidReceiveMessage(message => {
    if (message?.type === "folder-test-result") replies.set(message.id, message.value);
  });
  const html = panel.panel.webview.html;
  const nonce = /script[^>]+nonce="([^"]+)"/.exec(html)?.[1];
  assert.ok(nonce, "The real webview has a CSP nonce");
  // Test-only instrumentation of this isolated panel; no production eval/message hook.
  const script = `<script nonce="${nonce}">
    const acquire = window.acquireVsCodeApi;
    let testApi;
    const handled = new Set();
    window.acquireVsCodeApi = () => (testApi = acquire());
    window.addEventListener("message", event => {
      const m = event.data;
      if (m?.type !== "folder-test-probe" || !testApi) return;
      const row = [...document.querySelectorAll(".frow")].find(r => r.textContent.includes(m.name || "item.txt"));
      // The runner repeats a request until it gets an answer; act only once per request.
      const act = !handled.has(m.id);
      handled.add(m.id);
      if (act && m.action === "open" && row) {
        row.dispatchEvent(new MouseEvent("mousedown", {bubbles:true,button:0}));
        row.dispatchEvent(new MouseEvent("click", {bubbles:true,button:0}));
        row.dispatchEvent(new MouseEvent("dblclick", {bubbles:true,button:0}));
      }
      if (act && m.action === "compare") document.querySelector(".preset-run-wrap button")?.click();
      if (act && m.action === "selectAll") document.body.dispatchEvent(new KeyboardEvent("keydown", {key:"a",code:"KeyA",ctrlKey:${process.platform !== "darwin"},metaKey:${process.platform === "darwin"},bubbles:true}));
      if (act && m.action === "refresh") {
        [...document.querySelectorAll("button")].find(b => /Refresh/i.test(b.title + " " + b.getAttribute("aria-label")))?.click();
      }
      if (act && m.action === "menu" && row) {
        const r = row.getBoundingClientRect(), at = {bubbles:true,button:2,clientX:r.left + 4,clientY:r.top + 4};
        row.dispatchEvent(new MouseEvent("mousedown", at));
        row.dispatchEvent(new MouseEvent("contextmenu", at));
      }
      if (act && m.action === "choose") [...document.querySelectorAll(".ctx-menu .menu-item")].find(item => item.querySelector(".mi-label")?.textContent === m.label)?.click();
      if (act && m.action === "start") document.querySelector(".modal button[type=submit]")?.click();
      testApi.postMessage({type:"folder-test-result",id:m.id,value:{
        gutter:row?.querySelector(".fstatus")?.textContent?.trim() ?? "",
        notice:document.body.textContent.includes("Folder comparison reads saved files on disk."),
        summary:document.querySelector(".statusbar")?.textContent ?? "",
        theme:document.body.className,
        menu:[...document.querySelectorAll(".ctx-menu .mi-label")].map(label => label.textContent),
        toolbar:[...document.querySelectorAll(".toolbar button")].map(button => button.title),
        modal:document.querySelector(".modal")?.textContent ?? "",
        width:innerWidth,
        layout:innerWidth + "x" + innerHeight + " " + document.visibilityState + " row " + JSON.stringify(row?.getBoundingClientRect() ?? null),
        body:document.body.innerText.slice(0, 2000)
      }});
    });
  </script>`;
  const instrumented = html.replace("</head>", `${script}</head>`);
  panel.panel.webview.html = instrumented;
  return {
    async request(action = "snapshot", extra: Record<string, string> = {}) {
      const token = ++id;
      return until(`folder UI probe ${action}`, async () => {
        if (replies.has(token)) return replies.get(token);
        await panel.panel.webview.postMessage({ type: "folder-test-probe", id: token, action, ...extra });
        return replies.get(token);
      }, 30000);
    },
    reload() { panel.panel.webview.html = instrumented.replace("</body>", `<!-- test reload ${Date.now()} --></body>`); },
    dispose() { listener.dispose(); }
  };
}

async function folderUi(panels: EmbeddedPanels, directory: string): Promise<void> {
  const left = path.join(directory, "ui-folder-left"), right = path.join(directory, "ui-folder-right");
  await mkdir(left);
  await mkdir(right);
  const a = path.join(left, "item.txt"), b = path.join(right, "item.txt");
  await writeFile(a, "same\n");
  await writeFile(b, "same\n");
  const parent = panels.open({ kind: "folder", paths: [left, right], titles: [], readOnly: [true, true], options: {} });
  await until("folder panel HTML", () => parent.panel.webview.html.includes('nonce="'));
  const probe = folderProbe(parent);
  const workbench = vscode.workspace.getConfiguration("workbench");
  const theme = workbench.inspect<string>("colorTheme")?.globalValue;
  try {
    try {
      await until("real folder UI row", async () => (await probe.request()).gutter === "=");
    } catch (error) {
      throw new Error(`${String(error)}\nFolder webview: ${(await probe.request()).body}`);
    }
    assert.equal((await probe.request()).notice, true);
    await probe.request("selectAll");
    await until("keyboard selection in the folder UI", async () => /selected/i.test((await probe.request()).summary));
    await workbench.update("colorTheme", "Default Light Modern", vscode.ConfigurationTarget.Global);
    await until("VS Code light theme", async () => (await probe.request()).theme.includes("vscode-light"));
    await workbench.update("colorTheme", "Default High Contrast", vscode.ConfigurationTarget.Global);
    await until("VS Code high contrast theme", async () => (await probe.request()).theme.includes("vscode-high-contrast"));
    await workbench.update("colorTheme", theme, vscode.ConfigurationTarget.Global);
    await probe.request("compare");
    await until("preset to call the real helper", () => parent.received.includes("quick_compare"));
    const before = new Set(panels.all);
    await probe.request("open");
    const child = await until("file child opened by actual row interaction", () => panels.all.find(panel => !before.has(panel)));
    await until("child UI disk comparison", () => child.received.includes("diff_texts"));
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(b));
    const replace = async (text: string) => {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
      assert.ok(await vscode.workspace.applyEdit(edit));
    };
    await replace("different\n");
    await child.handle("invoke", { cmd: "load_text", args: { path: b } });
    await new Promise(resolve => setTimeout(resolve, 700));
    assert.equal((await probe.request()).gutter, "=", "unsaved child text does not change the disk gutter");
    assert.ok(await document.save());
    await until("actual gutter to receive saved difference", async () => (await probe.request()).gutter === "≠");
    await replace("same\n");
    assert.ok(await document.save());
    await until("same origin to deliver another saved result", async () => (await probe.request()).gutter === "=");
    const epoch = parent.folderEpoch;
    await probe.request("refresh");
    await until("actual refresh to invalidate origins", () => parent.folderEpoch > epoch);
    const reloadEpoch = parent.folderEpoch;
    probe.reload();
    await until("folder panel reload to rescan", () => parent.folderEpoch > reloadEpoch);
    await until("reloaded metadata tree", async () => ["=", "≠"].includes((await probe.request()).gutter));
    assert.deepEqual(parent.state.spec.paths, [left, right]);
    const session = { id: `ui-${Date.now()}`, name: "UI saved folder", kind: "folder", paths: [left, right],
      options: parent.state.spec.options, modified: Date.now(), saved: true };
    await parent.handle("invoke", { cmd: "save_session", args: { session } });
    const existing = new Set(panels.all);
    const picking = vscode.commands.executeCommand("comparecraft.openSavedFolderSession");
    await new Promise(resolve => setTimeout(resolve, 500));
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    const restored = await until("saved folder Quick Pick to open a panel", () => panels.all.find(panel => !existing.has(panel)));
    await picking;
    assert.equal(restored.state.spec.sessionId, session.id);
    assert.equal(restored.state.spec.sessionName, session.name);
    await until("saved session to recompute tree", () => restored.received.includes("compare_folders"));
    await until("restored session to record a distinct recent", () => panels.folderSessions().some(item =>
      !item.saved && item.id === `recent:${session.id}`));
    assert.ok(panels.folderSessions().some(item => item.saved && item.id === session.id),
      "automatic restoration must not replace the named folder session");
    await parent.handle("invoke", { cmd: "delete_session", args: { id: session.id } });
    restored.panel.dispose();
    child.panel.dispose();
    console.log("PASS: actual folder UI presets, row drill-down, repeated saved-disk gutter callbacks, unsaved isolation, refresh invalidation, panel reload and saved-session Quick Pick.");
  } finally {
    await workbench.update("colorTheme", theme, vscode.ConfigurationTarget.Global);
    probe.dispose();
    parent.panel.dispose();
  }
}

/** Snapshots: the helper takes them, the panel saves them, and they stand in for folders as panel sides. */
async function snapshots(api: TestApi, directory: string): Promise<void> {
  const panels = api.embedded;
  const folder = path.join(directory, "snapshot-folder"), other = path.join(directory, "snapshot-other");
  await mkdir(path.join(folder, "sub"), { recursive: true });
  await mkdir(other, { recursive: true });
  await writeFile(path.join(folder, "sub", "a.txt"), "a\n");
  await writeFile(path.join(folder, "b.txt"), "b\n");
  const panel = panels.open({ kind: "folder", paths: [folder, other], titles: [], readOnly: [true, true], options: {} });
  const opened = new Set([...panels.all]);
  try {
    assert.equal((await panel.handle("capabilities", {}) as { folderOps: { snapshots: boolean } }).folderOps.snapshots, true);
    const invoke = (cmd: string, args: Record<string, unknown>) => panel.handle("invoke", { cmd, args });
    const snap = path.join(directory, "snapshot-folder.ccsnap");
    const save = () => invoke("save_snapshot", { dir: folder, out: snap, crc: true, emptyDirs: true, options: null }) as Promise<number>;
    await assert.rejects(save(), /Save dialog/);
    (panel as unknown as { saveTargets: Set<string> }).saveTargets.add(pathKey(snap));
    assert.equal(await save(), 3);
    const saved = JSON.parse(await readFile(snap, "utf8")) as { format: string; root: string; entries: { rel: string; crc?: number }[] };
    assert.deepEqual([saved.format, saved.root, saved.entries.map(entry => entry.rel).sort()], ["comparecraft-snapshot", folder, ["b.txt", "sub", "sub/a.txt"]]);
    assert.ok(saved.entries.find(entry => entry.rel === "b.txt")?.crc, "CRCs were asked for");
    // Compare Selected treats a snapshot and a folder as a folder comparison; the snapshot is never changed.
    await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", vscode.Uri.file(snap), [vscode.Uri.file(snap), vscode.Uri.file(folder)]);
    const compared = await until("the snapshot comparison", () => panels.all.find(item => !opened.has(item)));
    assert.deepEqual([compared.state.spec.kind, compared.state.spec.paths.map(pathKey)], ["folder", [snap, folder].map(pathKey)]);
    type Tree = { rel: string; status: string; children?: Tree[] };
    const flat = (node: Tree): string[] => (node.children ?? []).flatMap(child => [`${child.rel} ${child.status}`, ...flat(child)]);
    const compareInvoke = (cmd: string, args: Record<string, unknown>) => compared.handle("invoke", { cmd, args });
    const result = await compareInvoke("compare_folders", { left: snap, right: folder, options: { criteria: "crc" } }) as { root: Tree };
    assert.deepEqual(flat(result.root).sort(), ["b.txt same", "sub same", "sub/a.txt same"]);
    const refused = await compareInvoke("execute_actions", { actions: [
      { op: "copy", from: path.join(snap, "b.txt"), to: path.join(folder, "c.txt"), rel: "b.txt", dir: false, size: 2 },
      { op: "delete", to: path.join(snap, "b.txt"), rel: "b.txt", dir: false, size: 2 }
    ], useTrash: false }) as { ok: boolean; error?: string }[];
    assert.deepEqual(refused.map(item => item.ok), [false, false]);
    assert.match(refused[0]?.error ?? "", /snapshot-folder\.ccsnap is a folder snapshot/);
    await assert.rejects(stat(path.join(folder, "c.txt")));
    console.log("PASS: folder snapshots are taken by the helper and saved by the panel, then compared like folders and never changed.");
  } finally {
    for (const item of panels.all.filter(candidate => !opened.has(candidate))) item.panel.dispose();
    panel.panel.dispose();
  }
}

/** Reports: the helper makes them; panels copy, show (a browser locally, else a tab) and save them. */
async function reports(api: TestApi, directory: string): Promise<void> {
  const panels = api.embedded;
  const a = path.join(directory, "report-a.txt"), b = path.join(directory, "report-b.txt");
  await writeFile(a, "one\ntwo\n");
  await writeFile(b, "one\nthree & more\n");
  const panel = panels.open({ paths: [a, b], titles: [], readOnly: [true, true], options: {} });
  const host = panels.host as { showReport: (report: { content: string; html: boolean; title: string }) => Promise<void> };
  const showReport = host.showReport;
  const shown: { content: string; html: boolean; title: string }[] = [];
  host.showReport = async report => { shown.push(report); };
  try {
    assert.equal((await panel.handle("capabilities", {}) as { reports: boolean }).reports, true);
    const make = (target: string, output: string[] = ["html-color"], request: unknown = { type: "pair", kind: "text", left: a, right: b }) =>
      panel.handle("invoke", { cmd: "make_report", args: { request, spec: { layout: "side-by-side", options: ["display-all"], title: "Pair report", outputOptions: output, css: null }, target } }) as Promise<string>;
    const html = await make("content");
    assert.match(html, /<html/);
    // Words are separate difference segments; "&" is escaped.
    assert.match(html, />three<\/span>.*>&amp;<\/span>/);
    assert.match(await make("content", []), /three & more/);
    // View in Browser: the host shows it (a browser locally, a tab in remote windows) and returns no path.
    assert.equal(await make("browser"), "");
    assert.deepEqual(shown.map(report => [report.title, report.html]), [["Pair report", true]]);
    // Reports are written only where this panel's Save dialog was answered.
    const saved = path.join(directory, "saved-report.html");
    await assert.rejects(make(`file:${saved}`), /Save As dialog/);
    (panel as unknown as { saveTargets: Set<string> }).saveTargets.add(pathKey(saved));
    assert.equal(await make(`file:${saved}`), saved);
    assert.equal(await readFile(saved, "utf8"), html);
    await assert.rejects(make("printer"), /Unknown report target/);
    // Report tabs run no scripts.
    api.reports.show({ content: html, html: true, title: "Pair report" });
    const tab = await until("the report tab", () => api.reports.all[0]);
    assert.equal(tab.webview.options.enableScripts, false);
    assert.match(tab.webview.html, /Content-Security-Policy/);
    assert.equal(api.reports.active?.title, "Pair report");
    tab.dispose();
    console.log("PASS: reports come from the helper; View in Browser shows them, Save As writes only where the Save dialog was answered, and report tabs run no scripts.");
  } finally {
    host.showReport = showReport;
    panel.panel.dispose();
  }
}

/** Open With: the user's external tools run on the panel's files; the default application only opens them. */
async function externalTools(api: TestApi, directory: string, node: string): Promise<void> {
  const panels = api.embedded;
  const config = vscode.workspace.getConfiguration("comparecraft");
  const [left, right] = ["tools left", "tools right"].map(name => path.join(directory, name)) as [string, string];
  await mkdir(left);
  await mkdir(right);
  const [a, b] = [path.join(left, "tool a.txt"), path.join(right, "tool b.txt")];
  const [out, script] = [path.join(directory, "tool-args.json"), path.join(directory, "record.cjs")];
  await writeFile(a, "a\n");
  await writeFile(b, "b\n");
  await writeFile(script, "require('fs').writeFileSync(process.argv[2] + '.tmp', JSON.stringify(process.argv.slice(3))); require('fs').renameSync(process.argv[2] + '.tmp', process.argv[2])");
  const recorded = async () => {
    const args = await until("the tool's arguments", () => readFile(out, "utf8").then(text => JSON.parse(text) as string[], () => undefined));
    await rm(out);
    return args;
  };
  await config.update("externalTools", [{ name: "Record", command: `"${node}" "${script}" "${out}" %1 %2 %F` }], vscode.ConfigurationTarget.Global);
  const panel = panels.open({ paths: [a, b], titles: [], readOnly: [true, true], options: {} });
  const folder = panels.open({ kind: "folder", paths: [left, right], titles: [], readOnly: [true, true], options: {} });
  const host = panels.host as { openInOS: (file: string) => Promise<boolean> };
  const openInOS = host.openInOS;
  const opened: string[] = [];
  host.openInOS = async file => { opened.push(file); return true; };
  try {
    const capabilities = await panel.handle("capabilities", {}) as { tools: string[]; openInOS: boolean };
    assert.deepEqual([capabilities.tools, capabilities.openInOS], [["Record"], true]);
    const run = (target: EmbeddedPanel, request: Record<string, unknown>) => target.handle("runTool", { index: 0, name: "Record", left: a, right: b, files: [a, b], ...request });
    // The program starts without a shell: the file names reach it unchanged.
    assert.match(String(await run(panel, {})), /record\.cjs/);
    assert.deepEqual(await recorded(), [a, b, a, b]);
    await run(folder, { right: "", files: [a] });
    assert.deepEqual(await recorded(), [a, "", a]);
    // Only files of the panel, and only the tool the menu showed.
    await assert.rejects(run(panel, { files: [script] }), /isn't part of this comparison/);
    await assert.rejects(run(folder, { left: script }), /isn't part of this comparison/);
    await assert.rejects(run(panel, { name: "Other" }), /changed in the settings/);
    // Open with Default Application, locally and trusted: this computer's application, for the panel's files only.
    await panel.handle("openPath", { path: a });
    assert.deepEqual(opened, [a]);
    await assert.rejects(panel.handle("openPath", { path: script }), /isn't part of this comparison/);
    await config.update("externalTools", undefined, vscode.ConfigurationTarget.Global);
    assert.deepEqual((await panel.handle("capabilities", {}) as { tools: string[] }).tools, []);
    await assert.rejects(run(panel, {}), /changed in the settings/);
    console.log("PASS: external tools run without a shell on the panel's files only, and Open with Default Application opens them locally.");
  } finally {
    host.openInOS = openInOS;
    await config.update("externalTools", undefined, vscode.ConfigurationTarget.Global);
    panel.panel.dispose();
    folder.panel.dispose();
  }
}

/** Folder Merge: Merge Folders opens a merge panel; the helper classifies and the panel copies into the output. */
async function folderMerge(panels: EmbeddedPanels, directory: string): Promise<void> {
  const [left, right, base] = ["merge-left", "merge-right", "merge-base"].map(name => path.join(directory, name)) as [string, string, string];
  const files: Record<string, [string | null, string | null, string | null]> = {
    "same.txt": ["same\n", "same\n", "same\n"],
    "left.txt": ["left change\n", "old\n", "old\n"],
    "right.txt": ["old\n", "right change\n", "old\n"],
    "conflict.txt": ["left\n", "right\n", "old\n"],
    "added.txt": ["added\n", null, null]
  };
  for (const [name, versions] of Object.entries(files)) {
    for (const [index, folder] of [left, right, base].entries()) {
      await mkdir(folder, { recursive: true });
      if (versions[index] !== null) await writeFile(path.join(folder, name), versions[index]!);
    }
  }
  const before = new Set(panels.all);
  await vscode.commands.executeCommand("comparecraft.mergeFolders", vscode.Uri.file(left), [vscode.Uri.file(left), vscode.Uri.file(right)]);
  const panel = await until("the merge panel", () => panels.all.find(item => !before.has(item)));
  const opened = new Set(panels.all);
  try {
    // Explorer URIs become paths as VS Code spells them (a lower-case drive letter on Windows).
    const key = (file: string) => file && pathKey(file);
    assert.deepEqual([panel.state.spec.kind, panel.state.spec.paths.map(key)], ["fmerge", [left, right, "", left].map(key)]);
    assert.equal(panel.panel.title, "Folder Merge: merge-left ↔ merge-right");
    assert.equal((await panel.handle("capabilities", {}) as { folderOps: { merge: boolean } }).folderOps.merge, true);
    const invoke = (cmd: string, args: Record<string, unknown>) => panel.handle("invoke", { cmd, args });
    type Merge = { items: { rel: string; status: string; output?: { size: number } }[]; summary: Record<string, number> };
    const merge = (output: string) => invoke("compare_folder_merge", { left, right, base, output, options: { criteria: "binary" } }) as Promise<Merge>;
    const statuses = (result: Merge) => Object.fromEntries(result.items.map(item => [item.rel, item.status]));
    const result = await merge(left);
    assert.deepEqual(statuses(result), { "added.txt": "left", "conflict.txt": "conflict", "left.txt": "left", "right.txt": "right", "same.txt": "same" });
    assert.equal(result.items.find(item => item.rel === "right.txt")?.output?.size, 4, "the output is the left folder");
    // A new output folder has no files yet; merging creates it.
    const output = path.join(directory, "merge-output");
    assert.ok((await merge(output)).items.every(item => !item.output));
    const copied = await invoke("execute_actions", { actions: [
      { op: "copy", from: path.join(right, "right.txt"), to: path.join(output, "right.txt"), rel: "right.txt", dir: false, size: 13 },
      { op: "copy", from: path.join(left, "left.txt"), to: path.join(output, "left.txt"), rel: "left.txt", dir: false, size: 12 }
    ], useTrash: false, backup: null }) as { ok: boolean }[];
    assert.ok(copied.every(item => item.ok), JSON.stringify(copied));
    assert.equal(await readFile(path.join(output, "right.txt"), "utf8"), "right change\n");
    assert.equal((await merge(output)).items.find(item => item.rel === "left.txt")?.output?.size, 12);
    // Merge Files opens a text merge of the three versions into the output file.
    await panel.handle("openTab", { kind: "merge", paths: [path.join(left, "conflict.txt"), path.join(right, "conflict.txt"), path.join(base, "conflict.txt"), path.join(output, "conflict.txt")] });
    const textMerge = await until("the text merge", () => panels.all.find(item => !opened.has(item)));
    assert.equal(textMerge.state.spec.kind, "merge");
    assert.equal(textMerge.state.spec.paths[3], path.join(output, "conflict.txt"));
    await assert.rejects(invoke("compare_folder_merge", { left, right, base: path.join(left, "same.txt"), output, options: {} }), /must be an existing directory/);
    console.log("PASS: Merge Folders opens a folder merge whose classification comes from the helper; merging copies into a new or existing output folder; Merge Files opens a text merge.");
  } finally {
    for (const item of panels.all.filter(candidate => !before.has(candidate))) item.panel.dispose();
  }
}

/** Folder Sync: Synchronize Folders opens a sync panel; the helper plans and the panel performs the plan. */
async function folderSync(panels: EmbeddedPanels, directory: string): Promise<void> {
  const left = path.join(directory, "sync-left"), right = path.join(directory, "sync-right");
  await mkdir(path.join(left, "sub"), { recursive: true });
  await mkdir(right, { recursive: true });
  await writeFile(path.join(left, "sub", "new.txt"), "new\n");
  await writeFile(path.join(left, "both.txt"), "left, newer\n");
  await writeFile(path.join(right, "both.txt"), "right\n");
  await utimes(path.join(right, "both.txt"), new Date(2020, 0, 1), new Date(2020, 0, 1));
  await writeFile(path.join(right, "extra.txt"), "extra\n");
  const before = new Set(panels.all);
  await vscode.commands.executeCommand("comparecraft.syncFolders", vscode.Uri.file(left), [vscode.Uri.file(left), vscode.Uri.file(right)]);
  const panel = await until("the sync panel", () => panels.all.find(item => !before.has(item)));
  try {
    assert.equal(panel.state.spec.kind, "sync");
    assert.equal(panel.panel.title, "Sync: sync-left ↔ sync-right");
    assert.equal((await panel.handle("capabilities", {}) as { folderOps: { sync: boolean } }).folderOps.sync, true);
    const invoke = (cmd: string, args: Record<string, unknown>) => panel.handle("invoke", { cmd, args });
    const plan = (mode: string) => invoke("plan_sync", { left, right, mode, options: { criteria: "timesize" } }) as Promise<PlannedAction[]>;
    const summary = (actions: PlannedAction[]) => actions.map(action => `${action.op} ${action.rel}`).sort();
    assert.deepEqual(summary(await plan("update-right")), ["copy both.txt", "copy sub"]);
    assert.deepEqual(summary(await plan("update-left")), ["copy extra.txt"]);
    const mirror = await plan("mirror-right");
    assert.deepEqual(summary(mirror), ["copy both.txt", "copy sub", "delete extra.txt"]);
    assert.deepEqual(mirror.find(action => action.rel === "sub"), { op: "copy", from: path.join(left, "sub"), to: path.join(right, "sub"), rel: "sub", dir: true, size: 4 });
    await assert.rejects(plan("sideways"), /Invalid sync mode/);
    assert.equal(await readFile(path.join(right, "both.txt"), "utf8"), "right\n", "planning changes nothing");
    // The webview runs the plan through the panel's file operations.
    const results = await invoke("execute_actions", { actions: mirror, useTrash: false, backup: null }) as { ok: boolean }[];
    assert.ok(results.every(result => result.ok), JSON.stringify(results));
    assert.deepEqual(await plan("mirror-right"), [], "the folders are in sync");
    await assert.rejects(stat(path.join(right, "extra.txt")));
    assert.equal(await readFile(path.join(right, "sub", "new.txt"), "utf8"), "new\n");
    console.log("PASS: Synchronize Folders opens a sync panel whose Update and Mirror plans come from the helper and run as panel file operations.");
  } finally {
    panel.panel.dispose();
  }
}

type Confirm = (message: string, detail: string | undefined, buttons: readonly string[]) => Promise<string | undefined>;

/** Folder file operations: the host's checks, results the helper then compares, approvals, backups, trash, and the actual folder UI. */
async function folderOperations(panels: EmbeddedPanels, directory: string): Promise<void> {
  const left = path.join(directory, "copy-left"), right = path.join(directory, "copy-right");
  await mkdir(path.join(left, "tree", "sub"), { recursive: true });
  await mkdir(path.join(right, "tree"), { recursive: true });
  // Mid-millisecond times are stored exactly by every Node version (see diskFs.ts).
  const when = Date.UTC(2021, 4, 6, 7, 8, 9, 1);
  const write = async (file: string, text: string, ms = when) => {
    await writeFile(file, text);
    await utimes(file, (ms + 0.5) / 1000, (ms + 0.5) / 1000);
  };
  await write(path.join(left, "new.txt"), "new\n");
  await write(path.join(left, "tree", "a.txt"), "a\n", when + 1000);
  await write(path.join(left, "tree", "sub", "b.txt"), "b\n", when + 2000);
  await write(path.join(right, "tree", "keep.txt"), "keep\n");
  await write(path.join(left, "edited.txt"), "left\n");
  await write(path.join(right, "edited.txt"), "right\n");
  await write(path.join(left, "move.txt"), "move\n");
  await write(path.join(left, "backup.txt"), "new\n");
  await write(path.join(right, "backup.txt"), "old\n");
  const panel = panels.open({ kind: "folder", paths: [left, right], titles: [], readOnly: [true, true], options: {} });
  const invoke = (cmd: string, args: Record<string, unknown>) => panel.handle("invoke", { cmd, args });
  type Tree = { rel: string; status: string; children?: Tree[] };
  const statuses = (node: Tree): Record<string, string> =>
    Object.fromEntries((node.children ?? []).flatMap(child => [[child.rel, child.status], ...Object.entries(statuses(child))]));
  // Zero tolerance: a copy that lost its modification time would show as different.
  const compare = async () => statuses((await invoke("compare_folders", { left, right, options: { criteria: "timesize", timeToleranceSecs: 0 } }) as { root: Tree }).root);
  const action = (op: string, fields: Record<string, unknown>, rel = "x") => ({ op, rel, dir: false, size: 0, ...fields });
  const copy = (from: string, to: string, rel: string) => action("copy", { from, to }, rel);
  const run = (actions: unknown[], useTrash = true) => invoke("execute_actions", { actions, useTrash, backup: null }) as Promise<{ ok: boolean; error?: string }[]>;
  const host = panels.host as { confirm: Confirm; folderStorage: FolderStorage };
  const confirm = host.confirm;
  const storage = host.folderStorage;
  const asked: string[] = [];
  let answer: string | undefined;
  host.confirm = async message => { asked.push(message); return answer; };
  const config = vscode.workspace.getConfiguration("comparecraft");
  try {
    assert.deepEqual((await panel.handle("capabilities", {}) as { folderOps: unknown }).folderOps,
      { change: true, trash: true, times: true, attributes: true, windows: process.platform === "win32", sync: true, merge: true, snapshots: true });
    const before = await compare();
    assert.deepEqual([before["new.txt"], before["tree/a.txt"], before["tree/keep.txt"]], ["left", "left", "right"]);
    const info = await invoke("item_info", { paths: [path.join(left, "new.txt"), path.join(right, "new.txt"), path.join(directory, "elsewhere.txt")] }) as { exists: boolean; dir: boolean; size: number; modified: number | null }[];
    assert.deepEqual(info.map(item => [item.exists, item.dir, item.size, item.modified]), [[true, false, 4, when], [false, false, 0, null], [false, false, 0, null]]);

    const results = await run([copy(path.join(left, "new.txt"), path.join(right, "new.txt"), "new.txt"), copy(path.join(left, "tree"), path.join(right, "tree"), "tree")]);
    assert.deepEqual(results, [{ rel: "new.txt", op: "copy", ok: true }, { rel: "tree", op: "copy", ok: true }]);
    assert.equal(await readFile(path.join(right, "tree", "sub", "b.txt"), "utf8"), "b\n");
    assert.equal(Math.floor((await stat(path.join(right, "new.txt"))).mtimeMs), when);
    const after = await compare();
    assert.deepEqual([after["new.txt"], after["tree/a.txt"], after["tree/sub/b.txt"], after["tree/keep.txt"], after["edited.txt"]], ["same", "same", "same", "right", "diff"],
      "folders merge into the other side and copies keep their times");

    // Move, rename, new folder, touch and attributes.
    const touched = Date.UTC(2018, 2, 3, 4, 5, 6);
    const others = await run([
      action("move", { from: path.join(left, "move.txt"), to: path.join(right, "move.txt") }),
      action("rename", { from: path.join(right, "move.txt"), to: path.join(right, "moved.txt") }),
      action("mkdir", { to: path.join(right, "made") }),
      action("touch", { to: path.join(right, "moved.txt"), time: touched }),
      ...(process.platform === "win32" ? [] : [action("chmod", { to: path.join(right, "moved.txt"), mode: 0o600, mask: 0o777 })])
    ]);
    assert.ok(others.every(result => result.ok), JSON.stringify(others));
    assert.equal(await readFile(path.join(right, "moved.txt"), "utf8"), "move\n");
    await assert.rejects(stat(path.join(left, "move.txt")));
    assert.equal((await stat(path.join(right, "made"))).isDirectory(), true);
    assert.equal(Math.floor((await stat(path.join(right, "moved.txt"))).mtimeMs), touched);
    if (process.platform !== "win32") assert.equal((await stat(path.join(right, "moved.txt"))).mode & 0o777, 0o600);
    await assert.rejects(invoke("execute_actions", { actions: [action("launch", { to: path.join(right, "x") })] }), /Unknown file operation/);
    await assert.rejects(invoke("execute_actions", { actions: [action("delete", { to: path.join(directory, "elsewhere.txt") })] }), /isn't inside the compared folders/);

    // Targets outside the compared folders need the user's agreement once per folder.
    const outside = path.join(directory, "copy-outside");
    await assert.rejects(run([copy(path.join(left, "new.txt"), path.join(outside, "new.txt"), "new.txt")]), /cancelled/);
    await assert.rejects(stat(path.join(outside, "new.txt")));
    answer = "Copy";
    assert.equal((await run([copy(path.join(left, "new.txt"), path.join(outside, "new.txt"), "new.txt")]))[0]?.ok, true);
    assert.equal((await run([copy(path.join(left, "edited.txt"), path.join(outside, "edited.txt"), "edited.txt")]))[0]?.ok, true);
    assert.deepEqual(asked, [`Copy an item into ${outside}?`, `Copy an item into ${outside}?`], "an approved folder isn't asked about again");

    // Backups follow VS Code settings.
    await config.update("backups.enabled", true, vscode.ConfigurationTarget.Global);
    assert.equal((await run([copy(path.join(left, "backup.txt"), path.join(right, "backup.txt"), "backup.txt")]))[0]?.ok, true);
    assert.equal(await readFile(path.join(right, "backup.txt"), "utf8"), "new\n");
    assert.equal(await readFile(path.join(right, "backup.txt.bak"), "utf8"), "old\n");
    await config.update("backups.enabled", undefined, vscode.ConfigurationTarget.Global);

    // Unsaved edits are never overwritten or copied from disk behind the editor's back.
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(right, "edited.txt")));
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(0, 0), "unsaved ");
    assert.ok(await vscode.workspace.applyEdit(edit));
    const refused = await run([copy(path.join(left, "edited.txt"), path.join(right, "edited.txt"), "edited.txt"), action("delete", { to: path.join(right, "edited.txt") })]);
    assert.deepEqual(refused.map(result => result.ok), [false, false]);
    assert.match(refused[0]?.error ?? "", /edited\.txt has unsaved changes in VS Code/);
    assert.equal(await readFile(path.join(right, "edited.txt"), "utf8"), "right\n");
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    await until("the unsaved edit to be reverted", () => !document.isDirty);

    // Delete: VS Code's trash in a local window. It can't take everything (for example a tmpfs /tmp), and then
    // VS Code asks before deleting permanently.
    asked.length = 0;
    answer = "Delete Permanently";
    const deleted = await run([action("delete", { to: path.join(right, "made") })]);
    assert.equal(deleted[0]?.ok, true, JSON.stringify(deleted));
    await assert.rejects(stat(path.join(right, "made")));
    assert.ok(asked.every(message => message === "made can't be moved to a recycle bin here. Delete it permanently?"), asked.join("; "));
    asked.length = 0;
    assert.equal((await run([action("delete", { to: path.join(right, "moved.txt") })], false))[0]?.ok, true);
    await assert.rejects(stat(path.join(right, "moved.txt")));
    assert.deepEqual(asked, [], "deleting without the recycle bin was the user's choice in the Delete dialog");
    // A recycle bin that takes an item ends its deletion, also for an item of the other kind in a copy's way.
    const recycled: string[] = [];
    host.folderStorage = { ...storage, disk: { ...storage.disk!, trash: async file => {
      recycled.push(file);
      await rm(file, { recursive: true });
      return true;
    } } };
    await mkdir(path.join(right, "kind"));
    await writeFile(path.join(left, "kind"), "now a file\n");
    const trashed = await run([action("delete", { to: path.join(right, "edited.txt") }), copy(path.join(left, "kind"), path.join(right, "kind"), "kind")]);
    assert.deepEqual(trashed, [{ rel: "x", op: "delete", ok: true }, { rel: "kind", op: "copy", ok: true }]);
    assert.deepEqual(recycled, [path.join(right, "edited.txt"), path.join(right, "kind")]);
    assert.equal(await readFile(path.join(right, "kind"), "utf8"), "now a file\n");
    assert.deepEqual(asked, []);
    console.log("PASS: folder panels copy (keeping times), merge, move, rename, create, touch, change attributes and delete; outside targets need agreement; backups follow settings; unsaved files are refused.");
  } finally {
    host.confirm = confirm;
    host.folderStorage = storage;
    await config.update("backups.enabled", undefined, vscode.ConfigurationTarget.Global);
    panel.panel.dispose();
  }

  const uiLeft = path.join(directory, "ui-copy-left"), uiRight = path.join(directory, "ui-copy-right");
  await mkdir(uiLeft);
  await mkdir(uiRight);
  await writeFile(path.join(uiLeft, "only.txt"), "copied by the folder view\n");
  // Test windows are small; clicks must land on a side of a laid-out row, as a user's do.
  for (const command of ["workbench.action.closeSidebar", "workbench.action.closeAuxiliaryBar", "workbench.action.closePanel"]) {
    await Promise.resolve(vscode.commands.executeCommand(command)).catch(() => undefined);
  }
  const ui = panels.open({ kind: "folder", paths: [uiLeft, uiRight], titles: [], readOnly: [true, true], options: {} });
  await until("folder panel HTML", () => ui.panel.webview.html.includes('nonce="'));
  const probe = folderProbe(ui);
  const row = { name: "only.txt" };
  try {
    await until("the left-only row", async () => (await probe.request("snapshot", row)).gutter === "◧");
    await until("a panel wide enough to click a side", async () => (await probe.request("snapshot", row)).width >= 300);
    const toolbar = (await probe.request("snapshot", row)).toolbar;
    assert.ok(toolbar.some(title => title.startsWith("Copy to Right")), toolbar.join(", "));
    assert.ok(toolbar.some(title => title.startsWith("Delete")), toolbar.join(", "));
    const opened = await probe.request("menu", row);
    const menu = opened.menu;
    assert.ok(menu.includes("Copy to Right"), `${menu.join(", ")} (${opened.layout})`);
    for (const label of ["Move to Right", "Copy to Folder…", "Delete…", "Rename…", "Touch…", "Attributes…"]) assert.ok(menu.includes(label), `${label} in ${menu.join(", ")}`);
    await probe.request("choose", { label: "Copy to Right" });
    await until("the Copy to Side dialog", async () => (await probe.request()).modal.includes("Copy to Side"));
    await probe.request("start");
    await until("the copy on disk", () => readFile(path.join(uiRight, "only.txt"), "utf8").then(text => text === "copied by the folder view\n", () => false));
    await until("the refreshed row", async () => (await probe.request("snapshot", row)).gutter === "=");
    console.log("PASS: the actual folder UI offers Copy to Right in the row menu and toolbar, confirms, copies the file, and then shows it as the same.");
  } finally {
    probe.dispose();
    ui.panel.dispose();
  }
}
