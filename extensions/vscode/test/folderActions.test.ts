import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { diskFs } from "../src/diskFs";
import { backupPath, parseFolderActions } from "../src/embeddedCore";
import { changeMode, copyItem, deleteItem, makeFolder, moveItem, renameItem, saveBackup, touchItem, type OpsContext } from "../src/folderActions";
import { samePath, withinFolder } from "../src/paths";
import { createDiskTrash, isWindowsDrivePath, trashMethod, WindowsRecycleBin, xdgTrash } from "../src/trash";

const windows = process.platform === "win32";

async function scratch(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "comparecraft-ops-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** A disk context whose trash records items (and deletes them), with optional backups. */
function context(roots: string[], options: { trash?: boolean; backups?: string } = {}) {
  const trashed: string[] = [], reports: number[] = [];
  let cancel = false;
  const disk = diskFs(async file => {
    if (options.trash === false) return false;
    trashed.push(file);
    await rm(file, { recursive: true });
    return true;
  });
  const ctx: OpsContext = {
    fsFor: () => disk,
    rootOf: file => roots.find(root => samePath(root, file) || withinFolder(root, file)),
    backup: async file => {
      if (options.backups && (await disk.lstat(file))?.type === "file") await saveBackup(disk, file, backupPath(file, options.backups));
    },
    discard: async file => {
      if (!(await disk.trash(file))) await disk.remove(file);
    },
    progress: { report: files => reports.push(files), cancelled: () => cancel }
  };
  return { ctx, trashed, reports, cancel: () => { cancel = true; } };
}

const exists = (file: string) => lstat(file).then(() => true, () => false);

test("folder panels accept operations inside the compared folders; copy and move targets elsewhere need approval", () => {
  const left = path.resolve("cmp", "left"), right = path.resolve("cmp", "right"), elsewhere = path.resolve("elsewhere");
  const roots = [left, right];
  const item = (op: string, fields: Record<string, unknown>) => ({ op, rel: "a.txt", dir: false, size: 1, ...fields });
  const parsed = parseFolderActions([
    item("copy", { from: path.join(left, "a.txt"), to: path.join(right, "a.txt") }),
    item("move", { from: path.join(right, "d", "b"), to: path.join(elsewhere, "b") }),
    item("delete", { to: path.join(left, "a.txt") }),
    item("rename", { from: path.join(left, "a.txt"), to: path.join(left, "A.txt") }),
    item("mkdir", { to: path.join(right, "new") }),
    item("touch", { to: path.join(left, "a.txt"), time: 1_000, recursive: true }),
    item("touch", { to: path.join(left, "a.txt"), from: path.join(right, "a.txt") }),
    item("chmod", { to: path.join(left, "a.txt"), mode: 0o644, mask: 0o222 })
  ], roots);
  assert.deepEqual(parsed.actions.map(action => action.op), ["copy", "move", "delete", "rename", "mkdir", "touch", "touch", "chmod"]);
  assert.deepEqual(parsed.outside, [path.join(elsewhere, "b")]);
  assert.deepEqual(parsed.actions[5], { op: "touch", to: path.join(left, "a.txt"), rel: "a.txt", time: 1_000, recursive: true });
  const refuse = (fields: Record<string, unknown>, message: RegExp) =>
    assert.throws(() => parseFolderActions([item(String(fields.op), fields)], roots), message, JSON.stringify(fields));
  refuse({ op: "copy", from: path.join(elsewhere, "a"), to: path.join(right, "a") }, /source isn't inside the compared folders/);
  refuse({ op: "copy", from: path.join(left, "a"), to: path.join(left, "a", "b") }, /overlap/);
  refuse({ op: "move", from: path.join(left, "a", "b"), to: path.join(left, "a") }, /overlap/);
  refuse({ op: "delete", to: left }, /isn't inside the compared folders/);
  refuse({ op: "delete", to: path.join(right, "..", "elsewhere", "x") }, /isn't inside the compared folders/);
  refuse({ op: "rename", from: path.join(left, "a.txt"), to: path.join(right, "a.txt") }, /another folder/);
  refuse({ op: "rename", from: path.join(left, "a.txt"), to: path.join(left, "a.txt") }, /didn't change/);
  refuse({ op: "mkdir", to: path.join(elsewhere, "new") }, /isn't inside the compared folders/);
  refuse({ op: "touch", to: path.join(left, "a"), time: Number.NaN }, /invalid time/);
  refuse({ op: "chmod", to: path.join(left, "a"), mode: 0o10000, mask: 0o777 }, /invalid permissions/);
  refuse({ op: "launch", to: path.join(left, "a") }, /Unknown file operation/);
  assert.throws(() => parseFolderActions({}, roots), /Invalid file operations/);
  assert.throws(() => parseFolderActions([item("copy", { from: "relative", to: path.join(right, "a") })], roots), /must be absolute/);
});

test("backups are named like the desktop app's", () => {
  const file = path.resolve("dir", "abc.txt"), sibling = (name: string) => path.join(path.dirname(file), name);
  assert.equal(backupPath(file, "nameExtBak"), sibling("abc.txt.bak"));
  assert.equal(backupPath(file, "nameTildeExt"), sibling("abc~.txt"));
  assert.equal(backupPath(file, "nameExtTilde"), sibling("abc.txt~"));
  assert.equal(backupPath(file, "tildeNameExt"), sibling("~abc.txt"));
  assert.equal(backupPath(file, "nameBak"), sibling("abc.bak"));
  assert.equal(backupPath(file, "nameBakExt"), sibling("abc.bak.txt"));
  assert.equal(backupPath(path.resolve("dir", ".bashrc"), "nameBakExt"), path.resolve("dir", ".bashrc.bak"));
  assert.equal(backupPath(file, "folder", "old/backups"), path.join(path.dirname(file), "old", "backups", "abc.txt"));
  assert.equal(backupPath(file, "folder", path.resolve("all")), path.join(path.resolve("all"), "abc.txt"));
  assert.equal(backupPath(file, "folder", ""), sibling("abc.txt.bak"));
  assert.throws(() => backupPath(file, "folder", "../outside"), /must not contain/);
  assert.equal(backupPath("vscode-vfs://github/o/r/a.txt", "nameExtBak"), "vscode-vfs://github/o/r/a.txt.bak");
  assert.throws(() => backupPath("vscode-vfs://github/o/r/a.txt", "folder", path.resolve("all")), /relative/);
});

test("copy and move merge folders, replace files with backups, keep times and replace the other kind through the trash", async () => {
  await scratch(async root => {
    const left = path.join(root, "left"), right = path.join(root, "right");
    await mkdir(path.join(left, "dir", "sub"), { recursive: true });
    await mkdir(path.join(right, "dir"), { recursive: true });
    await writeFile(path.join(left, "a.txt"), "left a");
    await writeFile(path.join(right, "a.txt"), "right a");
    await writeFile(path.join(left, "dir", "changed.txt"), "new");
    await writeFile(path.join(left, "dir", "sub", "deep.txt"), "deep");
    await writeFile(path.join(right, "dir", "changed.txt"), "old");
    await writeFile(path.join(right, "dir", "right-only.txt"), "kept");
    // Node 20 (VS Code 1.95) would store a plain copy of this time as the millisecond before.
    const when = Date.UTC(2020, 0, 2, 3, 4, 5, 1) + 0.5;
    await utimes(path.join(left, "a.txt"), when / 1000, when / 1000);
    const { ctx, trashed, reports } = context([left, right], { backups: "nameExtBak" });

    await copyItem(ctx, path.join(left, "a.txt"), path.join(right, "a.txt"));
    assert.equal(await readFile(path.join(right, "a.txt"), "utf8"), "left a");
    assert.equal(await readFile(path.join(right, "a.txt.bak"), "utf8"), "right a", "the replaced file was backed up");
    assert.equal(Math.floor((await stat(path.join(right, "a.txt"))).mtimeMs), Math.floor(when));
    await copyItem(ctx, path.join(left, "dir"), path.join(right, "dir"));
    assert.equal(await readFile(path.join(right, "dir", "changed.txt"), "utf8"), "new");
    assert.equal(await readFile(path.join(right, "dir", "sub", "deep.txt"), "utf8"), "deep");
    assert.equal(await readFile(path.join(right, "dir", "right-only.txt"), "utf8"), "kept");
    assert.equal(await exists(path.join(right, "dir", "changed.txt.bak")), false, "like the desktop app, only the item itself is backed up");
    assert.deepEqual(reports.slice(-2), [1, 2]);
    await copyItem(ctx, path.join(left, "dir", "sub"), path.join(right, "only-left", "sub"));
    assert.equal(await readFile(path.join(right, "only-left", "sub", "deep.txt"), "utf8"), "deep", "missing parent folders are created");

    // An item of the other kind in the way is discarded, as the desktop app does.
    await mkdir(path.join(right, "kind"));
    await writeFile(path.join(left, "kind"), "a file");
    await copyItem(ctx, path.join(left, "kind"), path.join(right, "kind"));
    assert.equal(await readFile(path.join(right, "kind"), "utf8"), "a file");
    assert.deepEqual(trashed, [path.join(right, "kind")]);

    // Moves rename, and merge into existing folders.
    await mkdir(path.join(left, "move", "inner"), { recursive: true });
    await writeFile(path.join(left, "move", "inner", "m.txt"), "moved");
    await mkdir(path.join(right, "move"));
    await writeFile(path.join(right, "move", "there.txt"), "there");
    await moveItem(ctx, path.join(left, "move"), path.join(right, "move"));
    assert.equal(await exists(path.join(left, "move")), false);
    assert.equal(await readFile(path.join(right, "move", "inner", "m.txt"), "utf8"), "moved");
    assert.equal(await readFile(path.join(right, "move", "there.txt"), "utf8"), "there");
    await writeFile(path.join(left, "file.txt"), "file");
    await moveItem(ctx, path.join(left, "file.txt"), path.join(right, "new", "file.txt"));
    assert.equal(await readFile(path.join(right, "new", "file.txt"), "utf8"), "file");
    assert.equal(await exists(path.join(left, "file.txt")), false);
  });
});

test("delete, rename, new folder, touch and attributes", async () => {
  await scratch(async root => {
    const left = path.join(root, "left");
    await mkdir(path.join(left, "dir", "sub"), { recursive: true });
    await writeFile(path.join(left, "dir", "sub", "x.txt"), "x");
    await writeFile(path.join(left, "a.txt"), "a");
    await writeFile(path.join(left, "b.txt"), "b");
    const { ctx, trashed } = context([left]);

    await deleteItem(ctx, path.join(left, "dir"));
    assert.deepEqual(trashed, [path.join(left, "dir")]);
    await assert.rejects(deleteItem(ctx, path.join(left, "missing")), /doesn't exist/);
    const permanent = context([left], { trash: false });
    await writeFile(path.join(left, "gone.txt"), "g");
    await deleteItem(permanent.ctx, path.join(left, "gone.txt"));
    assert.equal(await exists(path.join(left, "gone.txt")), false);

    await renameItem(ctx, path.join(left, "a.txt"), path.join(left, "c.txt"));
    assert.deepEqual((await readdir(left)).sort(), ["b.txt", "c.txt"]);
    await assert.rejects(renameItem(ctx, path.join(left, "b.txt"), path.join(left, "c.txt")), /c\.txt already exists/);
    await renameItem(ctx, path.join(left, "b.txt"), path.join(left, "B.txt"));
    assert.ok((await readdir(left)).includes("B.txt"), "a change of letter case renames");

    await makeFolder(ctx, path.join(left, "new"));
    assert.equal((await stat(path.join(left, "new"))).isDirectory(), true);
    await assert.rejects(makeFolder(ctx, path.join(left, "c.txt")), /already exists/);

    await mkdir(path.join(left, "t", "inner"), { recursive: true });
    await writeFile(path.join(left, "t", "inner", "f.txt"), "f");
    const at = Date.UTC(2019, 5, 6, 7, 8, 9);
    await touchItem(ctx, path.join(left, "t"), { time: at }, true);
    for (const item of ["t", "t/inner", "t/inner/f.txt"]) assert.equal(Math.floor((await stat(path.join(left, item))).mtimeMs), at, item);
    await touchItem(ctx, path.join(left, "c.txt"), { from: path.join(left, "t", "inner", "f.txt") }, false);
    assert.equal(Math.floor((await stat(path.join(left, "c.txt"))).mtimeMs), at);

    await changeMode(ctx, path.join(left, "c.txt"), 0, 0o222);
    if (windows) {
      await assert.rejects(writeFile(path.join(left, "c.txt"), "x"));
    } else {
      assert.equal((await stat(path.join(left, "c.txt"))).mode & 0o222, 0);
      await changeMode(ctx, path.join(left, "c.txt"), 0o640, 0o777);
      assert.equal((await stat(path.join(left, "c.txt"))).mode & 0o777, 0o640);
    }
    await changeMode(ctx, path.join(left, "c.txt"), 0o200, 0o200);
  });
});

test("operations never follow symbolic links out of the compared folder or write over links", { skip: windows }, async () => {
  await scratch(async root => {
    const left = path.join(root, "left"), right = path.join(root, "right"), outside = path.join(root, "outside");
    for (const folder of [left, right, outside]) await mkdir(folder);
    await writeFile(path.join(left, "a.txt"), "a");
    await writeFile(path.join(outside, "secret.txt"), "secret");
    await symlink(outside, path.join(right, "escape"));
    await symlink(path.join(outside, "secret.txt"), path.join(right, "link.txt"));
    await mkdir(path.join(left, "dir"));
    await symlink(path.join(left, "dir"), path.join(left, "dir-link"));
    const { ctx } = context([left, right]);
    await assert.rejects(copyItem(ctx, path.join(left, "a.txt"), path.join(right, "escape", "a.txt")), /outside .* through a symbolic link/);
    await assert.rejects(deleteItem(ctx, path.join(right, "escape", "secret.txt")), /outside .* through a symbolic link/);
    await assert.rejects(moveItem(ctx, path.join(right, "escape", "secret.txt"), path.join(left, "s.txt")), /outside .* through a symbolic link/);
    await assert.rejects(touchItem(ctx, path.join(right, "escape", "secret.txt"), { time: 0 }, false), /outside .* through a symbolic link/);
    await assert.rejects(copyItem(ctx, path.join(left, "a.txt"), path.join(right, "link.txt")), /symbolic link, which CompareCraft doesn't copy over/);
    await assert.rejects(changeMode(ctx, path.join(right, "link.txt"), 0, 0o777), /symbolic link/);
    await assert.rejects(copyItem(ctx, path.join(left, "dir-link"), path.join(right, "dir-link")), /symbolic link to a folder/);
    assert.deepEqual(await readdir(outside), ["secret.txt"]);
    assert.equal(await readFile(path.join(outside, "secret.txt"), "utf8"), "secret");
    // Deleting a link deletes the link, not what it points to.
    await deleteItem(ctx, path.join(right, "link.txt"));
    assert.equal(await readFile(path.join(outside, "secret.txt"), "utf8"), "secret");
    // Copy to Folder creates a missing approved folder, but not through a link on the way.
    const approved = path.join(root, "new", "target");
    const { ctx: folderCtx } = context([left, approved, path.join(right, "escape", "made")]);
    await copyItem(folderCtx, path.join(left, "a.txt"), path.join(approved, "a.txt"));
    assert.equal(await readFile(path.join(approved, "a.txt"), "utf8"), "a");
    await copyItem(folderCtx, path.join(left, "a.txt"), path.join(right, "escape", "made", "a.txt"));
    assert.equal(await readFile(path.join(outside, "made", "a.txt"), "utf8"), "a", "an approved folder may be reached through a link of its own path");
    // Moving a link to a folder onto a real folder neither merges into it nor throws it away.
    await mkdir(path.join(right, "dir"));
    await writeFile(path.join(right, "dir", "only-right.txt"), "kept");
    await assert.rejects(moveItem(ctx, path.join(left, "dir-link"), path.join(right, "dir")), /symbolic link to a folder/);
    assert.equal(await readFile(path.join(right, "dir", "only-right.txt"), "utf8"), "kept");
    assert.equal((await lstat(path.join(left, "dir-link"))).isSymbolicLink(), true);
  });
});

test("in WSL, links stay in the distro's trash: wslpath would name what they point to", { skip: windows }, async () => {
  await scratch(async root => {
    const target = path.join(root, "target"), link = path.join(root, "link");
    await mkdir(target);
    await writeFile(path.join(target, "keep.txt"), "keep");
    await symlink(target, link);
    const previous = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = path.join(root, "share");
    const translated: string[] = [];
    const wsl = createDiskTrash({ localWindow: false, platform: "linux", wsl: true }, async () => true, undefined, async file => {
      translated.push(file);
      return "C:\\target";
    });
    try {
      assert.equal(await wsl.trash(link), true);
      assert.deepEqual(translated, [], "a link is never translated to a Windows path");
      assert.equal((await lstat(path.join(root, "share", "Trash", "files", "link"))).isSymbolicLink(), true);
      assert.equal(await readFile(path.join(target, "keep.txt"), "utf8"), "keep");
    } finally {
      wsl.dispose();
      if (previous === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previous;
    }
  });
});

test("a cancelled copy stops before the next file", async () => {
  await scratch(async root => {
    const left = path.join(root, "left"), right = path.join(root, "right");
    await mkdir(path.join(left, "dir"), { recursive: true });
    await mkdir(right);
    for (const name of ["1", "2", "3"]) await writeFile(path.join(left, "dir", name), name);
    const run = context([left, right]);
    run.cancel();
    await assert.rejects(copyItem(run.ctx, path.join(left, "dir"), path.join(right, "dir")), /cancelled/);
    assert.equal(await exists(path.join(right, "dir")), false);
  });
});

test("the Linux home trash records where items came from and never reuses a name", { skip: windows }, async () => {
  await scratch(async root => {
    const trash = path.join(root, "data", "Trash");
    const folder = path.join(root, "work");
    await mkdir(path.join(folder, "sub"), { recursive: true });
    await writeFile(path.join(folder, "a b%.txt"), "1");
    await writeFile(path.join(folder, "sub", "a b%.txt"), "2");
    const at = new Date(2024, 1, 3, 4, 5, 6);
    assert.equal(await xdgTrash(path.join(folder, "a b%.txt"), trash, at), true);
    assert.equal(await xdgTrash(path.join(folder, "sub", "a b%.txt"), trash, at), true);
    assert.equal(await xdgTrash(path.join(folder, "sub"), trash, at), true);
    assert.deepEqual((await readdir(path.join(trash, "files"))).sort(), ["a b%.txt", "a b%.txt.2", "sub"]);
    assert.equal(await readFile(path.join(trash, "files", "a b%.txt.2"), "utf8"), "2");
    assert.equal(await readFile(path.join(trash, "info", "a b%.txt.trashinfo"), "utf8"),
      `[Trash Info]\nPath=${path.join(folder, "a b%.txt").split("/").map(encodeURIComponent).join("/")}\nDeletionDate=2024-02-03T04:05:06\n`);
    assert.equal((await stat(path.join(trash, "files"))).mode & 0o777, 0o700);
    assert.equal(await exists(path.join(folder, "a b%.txt")), false);
    await assert.rejects(xdgTrash(path.join(folder, "missing"), trash));
  });
});

test("the Linux home trash takes only items on its own file system", { skip: windows || process.platform === "darwin" }, async (t) => {
  // /dev/shm is a separate file system on Linux hosts.
  const shm = await stat("/dev/shm").catch(() => undefined);
  if (!shm || shm.dev === (await stat(tmpdir())).dev) return t.skip("no second file system");
  const elsewhere = await mkdtemp("/dev/shm/comparecraft-ops-");
  try {
    await scratch(async root => {
      await writeFile(path.join(root, "x.txt"), "x");
      assert.equal(await xdgTrash(path.join(root, "x.txt"), path.join(elsewhere, "Trash")), false);
      assert.equal(await readFile(path.join(root, "x.txt"), "utf8"), "x", "nothing changes");
    });
  } finally {
    await rm(elsewhere, { recursive: true, force: true });
  }
});

test("deleted items go to VS Code's trash locally, the Recycle Bin on Windows hosts, the home trash elsewhere", async () => {
  assert.equal(trashMethod({ localWindow: true, platform: "linux", wsl: false }), "vscode");
  assert.equal(trashMethod({ localWindow: true, platform: "win32", wsl: false }), "vscode");
  assert.equal(trashMethod({ localWindow: false, platform: "win32", wsl: false }), "windows");
  assert.equal(trashMethod({ localWindow: false, platform: "linux", wsl: true }), "wsl");
  assert.equal(trashMethod({ localWindow: false, platform: "linux", wsl: false }), "xdg");
  assert.equal(trashMethod({ localWindow: false, platform: "freebsd", wsl: false }), "xdg");
  assert.equal(trashMethod({ localWindow: false, platform: "darwin", wsl: false }), "none");
  assert.equal(isWindowsDrivePath("C:\\Users\\me\\a.txt"), true);
  assert.equal(isWindowsDrivePath("\\\\server\\share\\a.txt"), true);
  assert.equal(isWindowsDrivePath("\\\\wsl.localhost\\Ubuntu\\home\\me\\a.txt"), false);
  assert.equal(isWindowsDrivePath("\\\\wsl$\\Ubuntu\\home\\me\\a.txt"), false);
  const asked: string[] = [];
  const local = createDiskTrash({ localWindow: true, platform: process.platform, wsl: false }, async file => { asked.push(file); return true; });
  assert.equal(await local.trash("/x"), true);
  assert.deepEqual(asked, ["/x"]);
  const mac = createDiskTrash({ localWindow: false, platform: "darwin", wsl: false }, async () => true);
  assert.equal(mac.method, "none");
  assert.equal(await mac.trash("/x"), false);
  // Without Windows PowerShell nothing is recycled, so the host asks instead.
  const missing = new WindowsRecycleBin([path.join(tmpdir(), "no-such-powershell.exe")]);
  assert.equal(await missing.recycle("C:\\x.txt"), false);
  missing.dispose();
});

test("Windows hosts recycle items into the Recycle Bin", { skip: !windows }, async () => {
  await scratch(async root => {
    const name = `comparecraft-recycle-${process.pid}-${Date.now()}.txt`;
    const file = path.join(root, name);
    await writeFile(file, "recycle me");
    await chmod(file, 0o666);
    const bin = new WindowsRecycleBin([path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")]);
    try {
      assert.equal(await bin.recycle(file), true);
      assert.equal(await exists(file), false);
      const listed = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "(New-Object -ComObject Shell.Application).Namespace(10).Items() | ForEach-Object { $_.Name }"], { encoding: "utf8" });
      assert.ok(listed.split(/\r?\n/).some(line => line.trim() === name || line.trim() === path.parse(name).name), `${name} is in the Recycle Bin`);
      assert.equal(await bin.recycle(path.join(root, "missing.txt")), false);
    } finally {
      bin.dispose();
    }
  });
});
