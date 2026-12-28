// Browser VS Code checks (VS Code for the Web in headless Chromium, run by scripts/test-web.cjs). The
// runner mounts a folder of sample files as the workspace.
import * as vscode from "vscode";
import type { TestApi } from "../../src/activate";
import type { EmbeddedPanel } from "../../src/embedded";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Check failed: ${message}`);
}

async function until<T>(what: string, probe: () => T | undefined | false | Promise<T | undefined | false>, timeout = 30000): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

export async function run(): Promise<void> {
  check(vscode.env.uiKind === vscode.UIKind.Web, "runs in browser VS Code");
  const extension = vscode.extensions.all.find(candidate => candidate.packageJSON.name === "comparecraft");
  check(extension, "the extension is installed");
  const api = (await extension.activate()) as TestApi | undefined;
  check(api?.embedded, "test-mode activation exposes the panels");
  const commands = await vscode.commands.getCommands(true);
  for (const id of ["compareSelectedEmbedded", "gitCompareHead", "openDesktop", "checkBackend"]) check(commands.includes(`comparecraft.${id}`), `command ${id} is registered`);
  for (const operation of ["desktop", "git", "revealInOS"] as const) check(api.denial(operation), `${operation} is unavailable in the browser`);
  check(!api.denial("reports"), "reports are made in the browser");
  check(!api.denial("folder"), "folders are compared in the browser");
  check(!api.denial("save"), "saving is allowed");

  const result = await vscode.commands.executeCommand<{ engine: string; environment: string } | undefined>("comparecraft.checkBackend");
  check(result?.engine === "wasm", `the WebAssembly engine compares (${JSON.stringify(result)})`);
  check(/browser/.test(result.environment), `environment ${result.environment}`);

  const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
  check(folder, "a workspace folder is open");
  const file = (name: string) => vscode.Uri.joinPath(folder, name);
  const opened = (before: Set<EmbeddedPanel>) => until("a new panel", () => api.embedded.all.find(panel => !before.has(panel)));

  const a = file("a.txt"), b = file("b.txt");
  let before = new Set(api.embedded.all);
  await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", a, [a, b]);
  const panel = await opened(before);
  check(panel.state.spec.paths[0] === a.toString(), `sides are URIs (${panel.state.spec.paths[0]})`);
  await until("the webview to diff", () => panel.received.includes("diff_texts"));
  const invoke = (cmd: string, args: Record<string, unknown>) => panel.handle("invoke", { cmd, args });
  const loaded = await invoke("load_text", { path: a.toString() }) as { lines: string[]; readOnly: boolean };
  check(loaded.lines.join("|") === "one|two", `loaded ${loaded.lines.join("|")}`);
  const diff = await invoke("diff_texts", { left: ["one", "two"], right: ["one", "three"], rules: {} }) as { identical: boolean; important: number };
  check(diff.identical === false && diff.important === 1, `WebAssembly diff ${JSON.stringify(diff)}`);
  const merged = await invoke("merge_texts", { base: ["x"], left: ["x", "l"], right: ["r", "x"], rules: {} }) as { conflicts: number };
  check(merged.conflicts === 0, `WebAssembly merge ${JSON.stringify(merged)}`);
  check(!loaded.readOnly, "the mounted folder is writable");
  await invoke("save_text", { path: a.toString(), lines: ["one", "saved"], finalNewline: true });
  check(new TextDecoder().decode(await vscode.workspace.fs.readFile(a)) === "one\nsaved\n", "saved through the file system provider");
  const capabilities = await panel.handle("capabilities", {}) as { desktop: boolean; revealInOS: boolean; tools: string[]; openInOS: boolean };
  check(!capabilities.desktop && !capabilities.revealInOS, "no desktop app or file manager");
  check(capabilities.tools.length === 0 && !capabilities.openInOS, "no external tools or default applications");
  // Reports: the WebAssembly engine reports on contents read through VS Code, under the files' own names.
  const report = (request: unknown, outputOptions: string[], target = "content") => invoke("make_report", {
    request, spec: { layout: "side-by-side", options: ["display-all"], title: "Browser report", outputOptions, css: null }, target
  }) as Promise<string>;
  const text = await report({ type: "pair", kind: "text", left: a.toString(), right: b.toString() }, []);
  check(text.startsWith("Browser report\nProduced: ") && text.includes(a.toString()) && text.includes("three"), `text report ${text.slice(0, 300)}`);
  const pictures = await report({ type: "pair", kind: "picture", left: file("one.png").toString(), right: file("two.png").toString() }, ["html-color"]);
  check(pictures.includes("<html") && pictures.includes("data:image/png;base64,"), `picture report ${pictures.slice(0, 200)}`);
  const shown = api.reports.all.length;
  check(await report({ type: "pair", kind: "hex", left: file("one.bin").toString(), right: file("two.bin").toString() }, ["html-color"], "browser") === "", "View in Browser");
  await until("the report tab", () => api.reports.all.length > shown);
  for (const tab of api.reports.all) tab.dispose();
  panel.panel.dispose();

  const views = { hex: ["one.bin", "two.bin", "hex_align"], table: ["one.csv", "two.csv", "compare_tables"], picture: ["one.png", "two.png", "pix_compare"] } as const;
  for (const [kind, [left, right, method]] of Object.entries(views)) {
    before = new Set(api.embedded.all);
    await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", file(left), [file(left), file(right)]);
    const view = await opened(before);
    check(view.state.spec.kind === kind, `${left} opens the ${kind} view (${view.state.spec.kind})`);
    await until(`the ${kind} view to compare`, () => view.received.includes(method));
    view.panel.dispose();
  }
  check(/browser/.test(api.denial("tools")?.reason ?? ""), "external tools explain they need desktop VS Code");

  // Folders: listed through VS Code and compared by the WebAssembly engine; changed through the provider.
  const left = file("left"), right = file("right");
  before = new Set(api.embedded.all);
  await vscode.commands.executeCommand("comparecraft.compareSelectedEmbedded", left, [left, right]);
  const folderPanel = await opened(before);
  check(folderPanel.state.spec.kind === "folder", `folders open a folder panel (${folderPanel.state.spec.kind})`);
  const folderInvoke = (cmd: string, args: Record<string, unknown>) => folderPanel.handle("invoke", { cmd, args });
  type Tree = { rel: string; status: string; children?: Tree[] };
  const statuses = (tree: Tree): Record<string, string> =>
    Object.fromEntries((tree.children ?? []).flatMap(child => [[child.rel, child.status], ...Object.entries(statuses(child))]));
  const compare = async (criteria: string) =>
    statuses((await folderInvoke("compare_folders", { left: left.toString(), right: right.toString(), options: { criteria } }) as { root: Tree }).root);
  const rules = await compare("rules");
  check(rules["same.txt"] === "same" && rules["changed.txt"] === "diff" && rules["only-left.txt"] === "left" && rules["sub/only-right.txt"] === "right",
    `folder statuses ${JSON.stringify(rules)}`);
  check(rules["sub/spaces.txt"] === "similar", `rules-based contents are compared (${rules["sub/spaces.txt"]})`);
  check((await compare("binary"))["sub/spaces.txt"] === "diff", "binary contents are compared");
  const support = await folderPanel.handle("folderSupport", {}) as { unsupported: string[] };
  check(support.unsupported.includes("respectGitignore"), `.gitignore handling is shown unavailable (${support.unsupported.join(", ")})`);
  const ops = (await folderPanel.handle("capabilities", {}) as { folderOps: Record<string, boolean> }).folderOps;
  check(ops.change && ops.sync && ops.merge && !ops.trash && !ops.times, `browser folder operations ${JSON.stringify(ops)}`);
  const at = (base: vscode.Uri, rel: string) => vscode.Uri.joinPath(base, rel).toString();
  const copied = await folderInvoke("execute_actions", { actions: [
    { op: "copy", from: at(left, "only-left.txt"), to: at(right, "only-left.txt"), rel: "only-left.txt", dir: false, size: 2 }
  ], useTrash: true }) as { ok: boolean; error?: string }[];
  check(copied[0]?.ok, `copied in the browser ${JSON.stringify(copied)}`);
  check(new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(right, "only-left.txt"))) === "x\n", "the copy is in the right folder");
  const items = await folderInvoke("compare_items", { left: left.toString(), right: right.toString(), rels: ["only-left.txt"], options: { criteria: "rules" } }) as ({ status: string } | null)[];
  check(items[0]?.status === "same", `refreshed item ${JSON.stringify(items)}`);
  const tree = (await folderInvoke("compare_folders", { left: left.toString(), right: right.toString(), options: { criteria: "rules" } }) as { root: Tree }).root;
  const folderReport = await folderInvoke("make_report", {
    request: { type: "folder", root: tree, leftBase: left.toString(), rightBase: right.toString(), options: { criteria: "rules" }, expanded: ["", "sub"] },
    spec: { layout: "side-by-side", options: ["display-all"], title: null, outputOptions: [], css: null }, target: "content"
  }) as string;
  check(folderReport.includes(left.toString()) && folderReport.includes("changed.txt") && folderReport.includes("only-right.txt"), `folder report ${folderReport.slice(0, 400)}`);
  const plan = await folderInvoke("plan_sync", { left: left.toString(), right: right.toString(), mode: "update-left", options: { criteria: "rules" } }) as { op: string; to: string }[];
  check(plan.some(action => action.op === "copy" && action.to === at(left, "sub/only-right.txt")), `sync plan ${JSON.stringify(plan)}`);
  // Browsers have no recycle bin: deleting asks first.
  const host = api.embedded.host as { confirm: (message: string, detail: string | undefined, buttons: readonly string[]) => Promise<string | undefined> };
  const confirm = host.confirm;
  host.confirm = async () => "Delete Permanently";
  try {
    const deleted = await folderInvoke("execute_actions", { actions: [{ op: "delete", to: at(right, "only-left.txt"), rel: "only-left.txt", dir: false, size: 2 }], useTrash: true }) as { ok: boolean }[];
    check(deleted[0]?.ok, "deleted after asking");
  } finally {
    host.confirm = confirm;
  }
  folderPanel.panel.dispose();
  // Folder Merge and snapshots work on listed folders too.
  before = new Set(api.embedded.all);
  await vscode.commands.executeCommand("comparecraft.mergeFolders", left, [left, right]);
  const mergePanel = await opened(before);
  check(mergePanel.state.spec.kind === "fmerge", `Merge Folders opens a folder merge (${mergePanel.state.spec.kind})`);
  const folderMerge = await mergePanel.handle("invoke", { cmd: "compare_folder_merge", args: {
    left: left.toString(), right: right.toString(), base: "", output: left.toString(), options: { criteria: "binary" }
  } }) as { items: { rel: string; status: string }[] };
  const mergeStatus = Object.fromEntries(folderMerge.items.map(item => [item.rel, item.status]));
  check(mergeStatus["same.txt"] === "same" && mergeStatus["changed.txt"] === "conflict" && mergeStatus["sub/only-right.txt"] === "right", `merge statuses ${JSON.stringify(mergeStatus)}`);
  mergePanel.panel.dispose();
  const snapshot = await api.embedded.snapshot(left.toString(), true, true, null);
  const parsed = JSON.parse(snapshot.text) as { root: string; entries: { rel: string; crc?: number }[] };
  check(parsed.root === left.toString() && parsed.entries.some(entry => entry.rel === "same.txt" && typeof entry.crc === "number"), `snapshot ${snapshot.text.slice(0, 300)}`);
  console.log("PASS: browser VS Code activates the web extension, compares, merges and saves text, opens hex/table/picture views, and compares, copies, syncs, merges, snapshots, deletes and reports on files and folders with the WebAssembly engine; desktop and Git features are unavailable.");
}
