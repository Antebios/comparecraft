import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const manifest = JSON.parse(readFileSync(path.resolve(__dirname, "..", "..", "package.json"), "utf8"));
const { resolveVSCodeExecutable } =
  require("../../scripts/vscode-executable.cjs") as {
    resolveVSCodeExecutable: (executable: string, platform?: string) => string;
  };
const childProcess: typeof import("node:child_process") = require("node:child_process");

test("VS Code executable resolution preserves existing paths and non-macOS platforms", () => {
  assert.equal(
    resolveVSCodeExecutable(process.execPath, "darwin"),
    process.execPath,
  );
  assert.equal(
    resolveVSCodeExecutable("/missing/code", "linux"),
    "/missing/code",
  );
  assert.equal(
    resolveVSCodeExecutable("C:\\missing\\Code.exe", "win32"),
    "C:\\missing\\Code.exe",
  );
});

test("VS Code executable resolution reads a renamed macOS binary from the bundle manifest", (context) => {
  const directory = mkdtempSync(
    path.join(tmpdir(), "comparecraft-vscode-bundle-"),
  );
  try {
    const contents = path.join(directory, "Visual Studio Code.app", "Contents");
    const executable = path.join(contents, "MacOS", "Electron");
    const resolved = path.join(contents, "MacOS", "Code");
    mkdirSync(path.dirname(resolved), { recursive: true });
    writeFileSync(resolved, "");
    context.mock.method(
      childProcess,
      "execFileSync",
      (command: string, args: string[]) => {
        assert.equal(command, "/usr/bin/plutil");
        assert.deepEqual(args, [
          "-extract",
          "CFBundleExecutable",
          "raw",
          "-o",
          "-",
          path.join(contents, "Info.plist"),
        ]);
        return "Code\n";
      },
    );
    assert.equal(resolveVSCodeExecutable(executable, "darwin"), resolved);
    rmSync(resolved);
    assert.throws(
      () => resolveVSCodeExecutable(executable, "darwin"),
      /bundle executable not found/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("manifest runs beside the workspace, has a browser entry, and supports untrusted and virtual workspaces in limited form", () => {
  for (const script of ["build", "test", "build:engine", "build:web", "test:web", "package:targets"]) assert.ok(manifest.scripts[script], script);
  assert.deepEqual(manifest.extensionKind, ["workspace"]);
  assert.equal(manifest.main, "./out/src/extension.js");
  assert.equal(manifest.browser, "./out/web/extension.js");
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, "limited");
  assert.deepEqual(manifest.capabilities.untrustedWorkspaces.restrictedConfigurations, ["comparecraft.desktopPath", "comparecraft.backendPath", "comparecraft.externalTools", "comparecraft.textRuleLibraryPath"]);
  assert.equal(manifest.capabilities.virtualWorkspaces.supported, "limited");
  // Context keys that show the menus for the current host and trust state are set at startup.
  assert.ok(manifest.activationEvents.includes("onStartupFinished"));
});

test("platform package shortcuts stage and package the matching target", () => {
  const targets = [
    "win32-x64", "win32-arm64", "linux-x64", "linux-arm64",
    "alpine-x64", "alpine-arm64", "darwin-x64", "darwin-arm64",
  ];
  const directory = mkdtempSync(path.join(tmpdir(), "comparecraft-package-shortcuts-"));
  const log = path.join(directory, "calls.jsonl");
  try {
    const scripts = Object.fromEntries(
      targets.map(target => [`package:${target}`, manifest.scripts[`package:${target}`]]),
    );
    scripts["stage:helper"] = "node record-arguments.cjs stage";
    scripts["package:targets"] = "node record-arguments.cjs package";
    writeFileSync(path.join(directory, "package.json"), JSON.stringify({ name: "package-shortcut-test", version: "1.0.0", private: true, scripts }));
    writeFileSync(path.join(directory, "record-arguments.cjs"), [
      'const { appendFileSync } = require("node:fs");',
      'appendFileSync(process.env.SHORTCUT_TEST_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");',
      'if (process.argv[2] === "stage" && process.env.SHORTCUT_TEST_FAIL_STAGE === "1") process.exit(1);',
    ].join("\n"));

    const run = (target: string, failStage = false) => {
      writeFileSync(log, "");
      const npm = process.platform === "win32" ? "npm.cmd" : "npm";
      return childProcess.spawnSync(`${npm} run package:${target}`, {
        cwd: directory,
        encoding: "utf8",
        shell: true,
        env: { ...process.env, SHORTCUT_TEST_LOG: log, SHORTCUT_TEST_FAIL_STAGE: failStage ? "1" : "0" },
      });
    };
    const calls = () => readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));

    for (const target of targets) {
      const result = run(target);
      assert.equal(result.status, 0, `${target}: ${result.error?.message ?? result.stderr}`);
      assert.deepEqual(calls(), [
        ["stage", "--target", target],
        ["package", "--helpers", "helpers", "--targets", target, "--no-universal"],
      ], target);
    }

    const failed = run("win32-x64", true);
    assert.notEqual(failed.status, 0);
    assert.deepEqual(calls(), [["stage", "--target", "win32-x64"]]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("all context menu commands exist and executable settings cannot be workspace settings", () => {
  const commands = new Set(manifest.contributes.commands.map((command: { command: string }) => command.command));
  assert.equal(commands.size, 31);
  assert.ok(commands.has("comparecraft.openSavedFolderSession"));
  const menus: Record<string, { command?: string; submenu?: string; when?: string }[]> = manifest.contributes.menus;
  for (const entries of Object.values(menus)) {
    for (const entry of entries) if (entry.command) assert.ok(commands.has(entry.command), entry.command);
  }
  for (const id of ["explorer/context", "editor/context", "editor/title/context"]) {
    assert.ok(menus[id]?.some(entry => entry.submenu === "comparecraft.comparisons" && entry.when?.includes("resourceScheme in comparecraft.schemes")));
  }
  // Synchronizing changes files, so it's only offered in trusted workspaces.
  for (const entry of Object.values(menus).flat().filter(entry => ["comparecraft.syncFolders", "comparecraft.mergeFolders", "comparecraft.saveFolderSnapshot"].includes(entry.command ?? ""))) {
    assert.match(entry.when ?? "", /isWorkspaceTrusted/);
  }
  const git = menus["comparecraft.comparisons"]?.find(entry => entry.submenu === "comparecraft.git");
  assert.match(git?.when ?? "", /comparecraft\.git && resourceScheme in comparecraft\.localSchemes/);
  for (const entry of [...menus["scm/resourceState/context"] ?? [], ...menus["comparecraft.scm"] ?? []]) assert.match(entry.when ?? "", /scmProvider == git.*comparecraft\.git/);
  // Desktop launches are hidden where the policy denies them (remote, browser, Restricted Mode).
  for (const id of ["comparecraft.compareSelectedDesktop", "comparecraft.openDesktop", "comparecraft.locateDesktop", "comparecraft.compareActiveDiff", "comparecraft.gitResolveConflict", "comparecraft.configureGitTools"]) {
    const entries = Object.values(menus).flat().filter(entry => entry.command === id);
    assert.ok(entries.length > 0 && entries.every(entry => entry.when?.includes("comparecraft.desktop")), id);
  }
  assert.deepEqual(menus["scm/resourceState/context"]?.map(entry => entry.submenu), ["comparecraft.scm"]);
  for (const id of ["comparecraft.gitResolveConflictEmbedded", "comparecraft.gitResolveConflict", "comparecraft.gitStageResolved"]) {
    assert.ok(menus["comparecraft.scm"]?.some(entry => entry.command === id && entry.when?.includes("scmResourceGroup == merge")), id);
  }
  for (const entry of menus["comparecraft.comparisons"] ?? []) {
    if (entry.command?.match(/Selected|selectLeft$|compareWithLeft|FileWith|FolderWith/)) assert.match(entry.when ?? "", /resourceScheme in comparecraft\.schemes/, entry.command);
  }
  const settings = manifest.contributes.configuration.properties;
  assert.equal(settings["comparecraft.defaultMode"].default, "embedded");
  assert.equal(settings["comparecraft.desktopPath"].scope, "machine");
  assert.equal(settings["comparecraft.backendPath"].scope, "machine");
  // Commands to run come from user or remote settings only.
  assert.equal(settings["comparecraft.externalTools"].scope, "machine");
  assert.equal(settings["comparecraft.textRuleLibraryPath"].scope, "machine");
});
