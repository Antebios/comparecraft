// Restricted Mode (untrusted workspace) checks, run by scripts/test-integration.cjs in a VS Code window
// that opens its folder without trust.
import * as vscode from "vscode";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TestApi } from "../src/activate";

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

async function until<T>(what: string, check: () => T | undefined | false | Promise<T | undefined | false>, timeout = 20000): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

async function runChecks(): Promise<void> {
  const directory = process.env.COMPARECRAFT_TEST_DIRECTORY;
  assert.ok(directory, "The runner provides the untrusted folder");
  assert.equal(vscode.workspace.isTrusted, false, "the folder opens in Restricted Mode");
  const extension = vscode.extensions.all.find(candidate => candidate.packageJSON.name === "comparecraft");
  assert.ok(extension, "Development extension must be installed");
  await extension.activate();
  const api = extension.exports as TestApi;
  const commands = await vscode.commands.getCommands(true);
  for (const id of ["compareSelectedEmbedded", "compareWithClipboard", "gitCompareHead", "openDesktop", "checkBackend"]) {
    assert.ok(commands.includes(`comparecraft.${id}`), id);
  }

  // Read-only comparisons work; saving, Git (repository configuration can run programs) and the
  // desktop app need trust.
  for (const operation of ["save", "git", "desktop", "files", "tools", "openInOS"] as const) assert.equal(api.denial(operation)?.fix, "trust", operation);
  assert.equal(api.denial("folder"), undefined);

  const helper = process.env.COMPARECRAFT_TEST_BACKEND;
  const config = vscode.workspace.getConfiguration("comparecraft");
  if (helper) await config.update("backendPath", helper, vscode.ConfigurationTarget.Global);
  // Configured external tools aren't offered or run until the workspace is trusted.
  await config.update("externalTools", [{ name: "Record", command: "node %1" }], vscode.ConfigurationTarget.Global);
  try {
    const check = await vscode.commands.executeCommand<{ engine: string; environment: string } | undefined>("comparecraft.checkBackend");
    assert.ok(check, "Check Embedded Backend works in Restricted Mode");
    assert.equal(check.environment, "VS Code desktop (Restricted Mode)");
    const a = path.join(directory, "a.txt"), b = path.join(directory, "b.txt");
    await writeFile(a, "one\ntwo\n");
    await writeFile(b, "one\nthree\n");
    const before = new Set(api.embedded.all);
    await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", vscode.Uri.file(a), [vscode.Uri.file(a), vscode.Uri.file(b)]);
    const panel = await until("the embedded comparison", () => api.embedded.all.find(item => !before.has(item)));
    await until("the comparison to load", () => panel.received.includes("diff_texts"));
    const loaded = await panel.handle("invoke", { cmd: "load_text", args: { path: a } }) as { readOnly: boolean; lines: string[] };
    assert.deepEqual(loaded.lines, ["one", "two"]);
    assert.equal(loaded.readOnly, true, "sides load read-only");
    assert.deepEqual(await panel.handle("capabilities", {}), {
      desktop: false, revealInOS: true, restricted: true, reports: true, tools: [], openInOS: false,
      folderOps: { change: false, trash: false, times: false, attributes: false, windows: false, sync: false, merge: false, snapshots: false }
    });
    // Enforced in the extension, not only in the view: a direct write request is refused.
    await assert.rejects(panel.handle("invoke", { cmd: "save_text", args: { path: a, lines: ["changed"], finalNewline: true } }), /Restricted Mode/);
    await assert.rejects(panel.handle("runTool", { index: 0, name: "Record", left: a, right: b, files: [a, b] }), /Restricted Mode/);
    await assert.rejects(panel.handle("desktopSession", {}), /Restricted Mode/);
    assert.equal(await readFile(a, "utf8"), "one\ntwo\n");
    panel.panel.dispose();

    // Folder comparisons are read-only and stay available where the helper is installed.
    const left = path.join(directory, "left"), right = path.join(directory, "right");
    await mkdir(left);
    await mkdir(right);
    await writeFile(path.join(left, "x.txt"), "x");
    // Folders compare with either engine (the helper, or WebAssembly on listed folders); copying needs trust.
    const before2 = new Set(api.embedded.all);
    await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", vscode.Uri.file(left), [vscode.Uri.file(left), vscode.Uri.file(right)]);
    const folder = await until("the folder comparison", () => api.embedded.all.find(item => !before2.has(item)));
    assert.equal(folder.state.spec.kind, "folder");
    assert.equal((await folder.handle("capabilities", {}) as { folderOps: { change: boolean } }).folderOps.change, false);
    await folder.handle("invoke", { cmd: "compare_folders", args: { left, right, options: {} } });
    const copy = { op: "copy", from: path.join(left, "x.txt"), to: path.join(right, "x.txt"), rel: "x.txt", dir: false, size: 1 };
    await assert.rejects(folder.handle("invoke", { cmd: "execute_actions", args: { actions: [copy] } }), /Restricted Mode/);
    await assert.rejects(readFile(path.join(right, "x.txt")), /ENOENT/);
    folder.panel.dispose();
    console.log(`PASS: Restricted Mode compares read-only with the ${check.engine} engine, shows folders without copying, and refuses saving, copying, external tools, Git and the desktop app.`);
  } finally {
    if (helper) await config.update("backendPath", undefined, vscode.ConfigurationTarget.Global);
    await config.update("externalTools", undefined, vscode.ConfigurationTarget.Global);
  }
}
