// Remote smoke checks (Remote-SSH, Dev Containers), run in the remote extension host by
// scripts/test-remote.cjs. The remote extension host doesn't inherit the runner's environment and its
// console stays on the remote host, so the runner writes remote-test.json into the workspace and reads
// remote-test.log and remote-test.result back.
import * as vscode from "vscode";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFile, mkdir, readFile, realpath, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { TestApi } from "../src/activate";
import type { EmbeddedPanel } from "../src/embedded";

interface Expectations {
  /** `vscode.env.remoteName`, for example "ssh-remote". */
  readonly remoteName: string;
  /** The window's remote authority, for example "ssh-remote+cc-remote-test". */
  readonly authority: string;
  /** How the environment is described, for example "a window connected to an SSH host". */
  readonly environment: string;
}

export async function run(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!folder) throw new Error("The runner opens the remote workspace folder.");
  const log = (line: string) => appendFile(path.join(folder, "remote-test.log"), `${line}\n`);
  const result = path.join(folder, "remote-test.result");
  try {
    await checks(folder, log);
  } catch (error) {
    await log(`FAIL: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    await writeFile(result, "fail");
    throw error;
  }
  await writeFile(result, "pass");
}

async function until<T>(what: string, check: () => T | undefined | false | Promise<T | undefined | false>, timeout = 30000): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

async function checks(folder: string, log: (line: string) => Promise<void>): Promise<void> {
  const expected = JSON.parse(await readFile(path.join(folder, "remote-test.json"), "utf8")) as Expectations;
  assert.equal(vscode.env.remoteName, expected.remoteName);
  const extension = vscode.extensions.all.find(candidate => candidate.packageJSON.name === "comparecraft");
  assert.ok(extension, "the extension is installed");
  assert.equal(extension.extensionKind, vscode.ExtensionKind.Workspace, "runs beside the workspace");
  assert.equal(process.platform, "linux");
  const api = (await extension.activate()) as TestApi;
  assert.ok(api?.embedded, "test-mode activation exposes the panels");

  const helper = path.join(extension.extensionPath, "bin", "comparecraft-backend");
  const check = await vscode.commands.executeCommand<{ engine: string; executable?: string; version: string; environment: string } | undefined>("comparecraft.checkBackend");
  assert.equal(check?.engine, "helper", "the bundled helper runs on the remote host");
  assert.equal(await realpath(check.executable!), await realpath(helper));
  assert.equal(check.environment, expected.environment);
  await log(`PASS: activated in the ${expected.remoteName} extension host; the bundled helper ${check.version} runs there (${helper}).`);

  assert.match(api.denial("desktop")?.reason ?? "", /connected to/);
  assert.ok(api.denial("revealInOS"), "the local file manager can't show remote files");
  for (const operation of ["save", "git", "folder", "files", "tools"] as const) assert.equal(api.denial(operation), undefined, operation);

  const opened = (before: Set<EmbeddedPanel>) => until("a new panel", () => api.embedded.all.find(panel => !before.has(panel)));
  const work = path.join(folder, "compare");
  await mkdir(path.join(work, "left"), { recursive: true });
  await mkdir(path.join(work, "right"), { recursive: true });
  const a = path.join(work, "left", "a.txt"), b = path.join(work, "right", "a.txt");
  await writeFile(a, "one\ntwo\n");
  await writeFile(b, "one\nthree\n");
  await writeFile(path.join(work, "left", "only.txt"), "left\n");

  let before = new Set(api.embedded.all);
  await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", vscode.Uri.file(a), [vscode.Uri.file(a), vscode.Uri.file(b)]);
  const text = await opened(before);
  assert.deepEqual(text.state.spec.paths, [a, b], "sides are paths on the remote host");
  await until("the helper diff", () => text.received.includes("diff_texts"));
  const invoke = (panel: EmbeddedPanel, cmd: string, args: Record<string, unknown>) => panel.handle("invoke", { cmd, args });
  const loaded = await invoke(text, "load_text", { path: a }) as { lines: string[]; readOnly: boolean };
  assert.deepEqual(loaded.lines, ["one", "two"]);
  assert.equal(loaded.readOnly, false);
  await invoke(text, "save_text", { path: a, lines: ["one", "saved"], finalNewline: true });
  assert.equal(await readFile(a, "utf8"), "one\nsaved\n");
  assert.deepEqual(await text.handle("capabilities", {}), {
    desktop: false, revealInOS: false, restricted: false, reports: true, tools: [], openInOS: false,
    folderOps: { change: false, trash: false, times: false, attributes: false, windows: false, sync: false, merge: false, snapshots: false }
  });
  // Explorer drops arrive as vscode-remote URIs and become paths on the remote host.
  assert.deepEqual(await text.handle("dropPaths", { uris: [`vscode-remote://${expected.authority}${b}`] }), [b]);
  text.panel.dispose();
  await log("PASS: embedded text comparison loads, diffs and saves remote files; Explorer drops become remote paths; the desktop app and the local file manager are unavailable.");

  const left = path.join(work, "left"), right = path.join(work, "right");
  before = new Set(api.embedded.all);
  await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", vscode.Uri.file(left), [vscode.Uri.file(left), vscode.Uri.file(right)]);
  const folderPanel = await opened(before);
  assert.equal(folderPanel.state.spec.kind, "folder");
  await until("the folder scan", () => folderPanel.received.includes("compare_folders"));
  const options = { criteria: "binary", timeToleranceSecs: 2, include: "", exclude: "", ignoreCaseNames: false, followSymlinks: false };
  const scan = await invoke(folderPanel, "compare_folders", { left, right, options }) as { summary: { files: number; diff: number; leftOnly: number } };
  assert.equal(scan.summary.diff, 1);
  assert.equal(scan.summary.leftOnly, 1);
  // Copy to Right, as from the folder view's row menu, writes on the remote host.
  assert.deepEqual((await folderPanel.handle("capabilities", {}) as { folderOps: unknown }).folderOps, { change: true, trash: true, times: true, attributes: true, windows: false, sync: true, merge: true, snapshots: true });
  const copied = await invoke(folderPanel, "execute_actions", {
    actions: [{ op: "copy", from: path.join(left, "only.txt"), to: path.join(right, "only.txt"), rel: "only.txt", dir: false, size: 5 }], useTrash: true, backup: null
  });
  assert.deepEqual(copied, [{ rel: "only.txt", op: "copy", ok: true }]);
  assert.equal(await readFile(path.join(right, "only.txt"), "utf8"), "left\n");
  const rescan = await invoke(folderPanel, "compare_folders", { left, right, options }) as { summary: { leftOnly: number } };
  assert.equal(rescan.summary.leftOnly, 0);
  await log("PASS: embedded folder comparison scans remote folders with the bundled helper and copies files to the other side on the remote host.");
  await folderFeatures(api, folderPanel, { folder, left, right, options, a, b }, expected, log);
  folderPanel.panel.dispose();

  const git = promisify(execFile);
  const repo = path.join(folder, "repo");
  await mkdir(repo, { recursive: true });
  const tracked = path.join(repo, "tracked.txt");
  await writeFile(tracked, "base\n");
  for (const args of [["init", "-q"], ["add", "tracked.txt"], ["-c", "user.name=CompareCraft", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "base"]]) {
    await git("git", args, { cwd: repo });
  }
  await writeFile(tracked, "base\nchanged\n");
  before = new Set(api.embedded.all);
  await vscode.commands.executeCommand("comparecraft.gitCompareHead", vscode.Uri.file(tracked));
  const gitPanel = await opened(before);
  // HEAD is read-only content; the working file is the editable right side.
  assert.deepEqual(gitPanel.state.spec.paths, ["", tracked]);
  assert.deepEqual((gitPanel.state.spec.options.content as (string[] | null)[])[0], ["base"]);
  await until("the helper diff", () => gitPanel.received.includes("diff_texts"));
  gitPanel.panel.dispose();
  await log("PASS: Git compare with HEAD runs git on the remote host and opens an embedded comparison.");
}

type Confirm = (message: string, detail: string | undefined, buttons: readonly string[]) => Promise<string | undefined>;

/** File operations, Folder Sync and Merge, snapshots, reports, external tools and sessions on the remote host. */
async function folderFeatures(api: TestApi, panel: EmbeddedPanel, at: { folder: string; left: string; right: string; options: Record<string, unknown>; a: string; b: string },
  expected: Expectations, log: (line: string) => Promise<void>): Promise<void> {
  const { folder, left, right, options } = at;
  const invoke = (target: EmbeddedPanel, cmd: string, args: Record<string, unknown>) => target.handle("invoke", { cmd, args });
  const host = api.embedded.host as unknown as { confirm: Confirm; machine(): { remote?: string; name?: string; host?: string } };
  const confirm = host.confirm;
  const asked: string[] = [];
  host.confirm = async (message, _detail, buttons) => { asked.push(message); return buttons[0]; };
  const config = vscode.workspace.getConfiguration("comparecraft");
  try {
    const action = (op: string, fields: Record<string, unknown>, rel = "x") => ({ op, rel, dir: false, size: 0, ...fields });
    const run = (actions: unknown[], useTrash = true) => invoke(panel, "execute_actions", { actions, useTrash, backup: null }) as Promise<{ ok: boolean; error?: string }[]>;
    await writeFile(path.join(left, "move.txt"), "move\n");
    const touched = Date.UTC(2018, 2, 3, 4, 5, 6);
    const done = await run([
      action("move", { from: path.join(left, "move.txt"), to: path.join(right, "move.txt") }),
      action("rename", { from: path.join(right, "move.txt"), to: path.join(right, "moved.txt") }),
      action("mkdir", { to: path.join(right, "made") }),
      action("touch", { to: path.join(right, "moved.txt"), time: touched }),
      action("chmod", { to: path.join(right, "moved.txt"), mode: 0o600, mask: 0o777 })
    ]);
    assert.ok(done.every(result => result.ok), JSON.stringify(done));
    const moved = await stat(path.join(right, "moved.txt"));
    assert.deepEqual([await readFile(path.join(right, "moved.txt"), "utf8"), Math.floor(moved.mtimeMs), moved.mode & 0o777], ["move\n", touched, 0o600]);
    await assert.rejects(stat(path.join(left, "move.txt")));
    assert.equal((await stat(path.join(right, "made"))).isDirectory(), true);
    // Delete: the XDG trash in the home folder takes items on its file system. Others (the dev container's
    // bind-mounted workspace) have no trash here: the user is asked, then they're deleted permanently.
    const trashed = path.join(os.homedir(), ".local", "share", "Trash", "files", "moved.txt");
    const homeDevice = (await stat(os.homedir())).dev === (await stat(right)).dev;
    const deleted = await run([action("delete", { to: path.join(right, "moved.txt") }, "moved.txt")]);
    assert.equal(deleted[0]?.ok, true, JSON.stringify(deleted));
    await assert.rejects(stat(path.join(right, "moved.txt")));
    if (homeDevice) {
      assert.equal(await readFile(trashed, "utf8"), "move\n");
      assert.deepEqual(asked, []);
    } else {
      await assert.rejects(stat(trashed));
      assert.deepEqual(asked, ["moved.txt can't be moved to a recycle bin here. Delete it permanently?"]);
    }
    await log(`PASS: folder panels move, rename, create, touch, change attributes and delete on the remote host (${homeDevice ? "into the home folder's XDG trash" : "permanently after asking: the bind-mounted workspace has no trash"}).`);

    // Folder Sync: the helper plans, the panel copies. Update copies the newer side, beyond the time tolerance.
    await utimes(path.join(right, "a.txt"), new Date(2020, 0, 1), new Date(2020, 0, 1));
    const plan = (mode: string) => invoke(panel, "plan_sync", { left, right, mode, options }) as Promise<{ op: string; rel: string }[]>;
    const update = await plan("update-right");
    assert.deepEqual(update.map(item => `${item.op} ${item.rel}`), ["copy a.txt"]);
    assert.ok((await run(update, false)).every(result => result.ok));
    assert.deepEqual(await plan("update-right"), []);
    assert.equal(await readFile(path.join(right, "a.txt"), "utf8"), await readFile(path.join(left, "a.txt"), "utf8"));
    // Folder Merge opens a merge panel whose classification comes from the helper.
    await writeFile(path.join(right, "extra.txt"), "extra\n");
    const before = new Set(api.embedded.all);
    await vscode.commands.executeCommand("comparecraft.mergeFolders", vscode.Uri.file(left), [vscode.Uri.file(left), vscode.Uri.file(right)]);
    const merge = await until("the folder merge", () => api.embedded.all.find(item => !before.has(item)));
    const merged = await invoke(merge, "compare_folder_merge", { left, right, base: "", output: left, options }) as { items: { rel: string; status: string }[] };
    merge.panel.dispose();
    const statuses = Object.fromEntries(merged.items.map(item => [item.rel, item.status]));
    assert.deepEqual([statuses["a.txt"], statuses["extra.txt"]], ["same", "right"], JSON.stringify(statuses));
    // Snapshots are written only where the panel's Save dialog was answered.
    const snapshot = path.join(folder, "left.ccsnap");
    (panel as unknown as { saveTargets: Set<string> }).saveTargets.add(snapshot);
    assert.equal(await invoke(panel, "save_snapshot", { dir: left, out: snapshot, crc: true, emptyDirs: true, options: null }), 2);
    assert.deepEqual((JSON.parse(await readFile(snapshot, "utf8")) as { entries: { rel: string }[] }).entries.map(entry => entry.rel).sort(), ["a.txt", "only.txt"]);
    // Reports: the helper makes them; View in Browser shows a report tab (no browser can open remote files).
    const tree = (await invoke(panel, "compare_folders", { left, right, options }) as { root: unknown }).root;
    const spec = { layout: "side-by-side", options: ["display-all"], title: "Remote report", outputOptions: ["html-color"], css: null };
    const report = await invoke(panel, "make_report", { request: { type: "folder", root: tree, leftBase: left, rightBase: right, options, expanded: [""] }, spec, target: "content" }) as string;
    assert.ok(report.includes("<html") && report.includes("only.txt"), report.slice(0, 300));
    const tabs = api.reports.all.length;
    assert.equal(await invoke(panel, "make_report", { request: { type: "pair", kind: "text", left: at.a, right: at.b }, spec, target: "browser" }), "");
    await until("the report tab", () => api.reports.all.length > tabs);
    for (const tab of api.reports.all) tab.dispose();
    await log("PASS: Folder Sync, Folder Merge, snapshots and reports work on the remote host; View in Browser opens a report tab.");

    // External tools are the remote's own settings and run there, without a shell of ours.
    const out = path.join(folder, "tool-out.txt");
    await config.update("externalTools", [{ name: "Record", command: `/bin/sh -c 'printf "%s\\n" "$@" > ${out}' tool %1 %2` }], vscode.ConfigurationTarget.Global);
    const capabilities = await panel.handle("capabilities", {}) as { tools: string[]; openInOS: boolean };
    assert.deepEqual([capabilities.tools, capabilities.openInOS], [["Record"], false]);
    await panel.handle("runTool", { index: 0, name: "Record", left: at.a, right: at.b, files: [at.a] });
    assert.equal(await until("the tool's output", () => readFile(out, "utf8").then(text => text.split("\n").length > 2 && text, () => undefined)), `${at.a}\n${at.b}\n`);
    // Saved sessions record the remote they were saved on.
    // The remote extension host can't see the window's remote authority: SSH hosts are told apart by host name,
    // dev containers by their workspace folder (a rebuilt container gets a new host name).
    const machine = host.machine();
    assert.deepEqual(machine, { remote: expected.remoteName, ...(expected.remoteName === "dev-container" ? { name: folder } : {}), host: os.hostname() });
    const session = { id: "remote-session", name: "Remote session", kind: "folder", paths: [left, right], options: {}, modified: Date.now(), saved: true };
    await invoke(panel, "save_session", { session });
    assert.deepEqual(api.embedded.folderSessions().find(item => item.id === session.id)?.machine, machine);
    assert.equal((await invoke(panel, "list_sessions", {}) as { id: string; savedOn?: string }[]).find(item => item.id === session.id)?.savedOn, undefined);
    await invoke(panel, "delete_session", { id: session.id });
    await log(`PASS: external tools from the remote's settings run on the remote host, and saved sessions record the remote (${JSON.stringify(machine)}).`);
  } finally {
    host.confirm = confirm;
    await config.update("externalTools", undefined, vscode.ConfigurationTarget.Global);
  }
}
