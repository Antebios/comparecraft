import assert from "node:assert/strict";
import { test } from "node:test";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ConflictError, dialogFilters, DocumentGuard, joinLines, MAX_READ_BYTES, pairViewKind, parseCopyActions, parseSpec, readBytes, readDataUrl, specFromInputs, splitLines,
  textFileFromBuffer, titleOf, unsupportedCommand
} from "../src/embeddedCore";
import { copyItem } from "../src/folderCopy";
import { desktopViewArguments } from "../src/process";
import { NodeFiles } from "../src/nodeFiles";
import type { FileAccess } from "../src/fileAccess";

/** Local files only; these tests never use URI strings. */
const files = new NodeFiles({} as FileAccess);

const a = path.resolve("a.txt"), b = path.resolve("b.txt");

test("read-only view specs keep their kind, files, titles and options only", () => {
  const bin = path.resolve("a.bin"), png = path.resolve("b.png");
  assert.deepEqual(parseSpec({ kind: "hex", paths: [bin, ""], titles: ["L", null], readOnly: [false], options: { x: 1 }, restore: [["ignored"], null], dirty: [true, false] }),
    { kind: "hex", paths: [bin, ""], titles: ["L", null], readOnly: [true, true], options: { x: 1 } });
  assert.deepEqual(parseSpec({ kind: "patch", paths: [a] }), { kind: "patch", paths: [a], titles: [], readOnly: [true], options: {} });
  for (const bad of [{ kind: "hex", paths: [bin, png, bin] }, { kind: "table", paths: ["rel.csv"] }, { kind: "picture", paths: [png], titles: [1] },
    { kind: "picture", paths: [png], options: [] }, { kind: "patch", paths: [] }, { kind: "patch", paths: [a, b] }, { kind: "patch", paths: [""] },
    { kind: "folder", paths: [] }, { kind: "edit", paths: [a] }]) {
    assert.throws(() => parseSpec(bad), Error, JSON.stringify(bad));
  }
  assert.equal(titleOf(parseSpec({ kind: "hex", paths: [bin, path.resolve("c.bin")] })), "Hex: a.bin ↔ c.bin");
  assert.equal(titleOf(parseSpec({ kind: "table", paths: [a, a] })), "Table: a.txt");
  assert.equal(titleOf(parseSpec({ kind: "picture", paths: [png, ""], titles: [null, "Right"] })), "Picture: b.png ↔ Right");
  assert.equal(titleOf(parseSpec({ kind: "patch", paths: [path.resolve("fix.patch")] })), "Patch: fix.patch");
});

test("folder specs persist only local paths, options and session identity", () => {
  const spec = parseSpec({ kind: "folder", paths: [a, ""], options: { include: "*.txt" },
    sessionId: "one", sessionName: "Work", locked: true });
  assert.equal(spec.kind, "folder");
  assert.equal(spec.sessionId, "one");
  assert.equal(spec.sessionName, "Work");
  assert.equal(spec.locked, true);
  assert.match(titleOf(spec), /^Folder:/);
  for (const invalid of [
    { kind: "folder", paths: ["", ""] }, { kind: "folder", paths: ["relative", a] },
    { kind: "folder", paths: [a, b], restore: [["dirty"], null] },
    { kind: "folder", paths: [a, b], locked: "yes" }
  ]) assert.throws(() => parseSpec(invalid));
});

test("folder panels accept only copies from one compared folder into the other", () => {
  const left = path.resolve("cmp", "left"), right = path.resolve("cmp", "right");
  const roots = [left, right] as const;
  const copy = (from: string, to: string, rel = "x") => ({ op: "copy", from, to, rel, dir: false, size: 1 });
  assert.deepEqual(parseCopyActions([copy(path.join(left, "a.txt"), path.join(right, "a.txt"), "a.txt"), copy(path.join(right, "d", "b"), path.join(left, "d", "b"), "d/b")], roots), [
    { from: path.join(left, "a.txt"), to: path.join(right, "a.txt"), rel: "a.txt", side: 1 },
    { from: path.join(right, "d", "b"), to: path.join(left, "d", "b"), rel: "d/b", side: 0 }
  ]);
  assert.throws(() => parseCopyActions([{ ...copy(path.join(left, "a"), path.join(right, "a")), op: "delete" }], roots), /"delete" isn't available/);
  for (const [from, to] of [
    [path.join(left, "a"), path.join(left, "b")],
    [path.join(left, "a"), path.resolve("elsewhere", "a")],
    [path.join(left, "a"), right],
    [path.join(left, "a"), path.join(right, "..", "left", "b")],
    [path.resolve("elsewhere", "a"), path.join(right, "a")]
  ]) assert.throws(() => parseCopyActions([copy(from!, to!)], roots), /from one compared folder into the other/, `${from} -> ${to}`);
  const outer = path.resolve("nest"), inner = path.join(outer, "inner");
  assert.throws(() => parseCopyActions([copy(inner, path.join(inner, "inner"))], [outer, inner]), /overlap/);
  assert.throws(() => parseCopyActions({}, roots), /Invalid file operations/);
  assert.throws(() => parseCopyActions([copy("relative", path.join(right, "a"))], roots), /must be absolute/);
});

test("Copy to Right/Left copies like the desktop app, but never through links, outside the folder or over another kind", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "comparecraft-copy-"));
  try {
    const left = path.join(root, "left"), right = path.join(root, "right");
    await mkdir(path.join(left, "dir", "sub"), { recursive: true });
    await mkdir(path.join(right, "dir"), { recursive: true });
    await writeFile(path.join(left, "a.txt"), "left a");
    await writeFile(path.join(left, "dir", "changed.txt"), "new");
    await writeFile(path.join(left, "dir", "sub", "deep.txt"), "deep");
    await writeFile(path.join(right, "dir", "changed.txt"), "old");
    await writeFile(path.join(right, "dir", "right-only.txt"), "kept");
    // Node 20 (VS Code 1.95) would store a plain copy of this time as the millisecond before.
    const when = Date.UTC(2020, 0, 2, 3, 4, 5, 1) + 0.5;
    await utimes(path.join(left, "a.txt"), when / 1000, when / 1000);
    const sourceMs = Math.floor((await stat(path.join(left, "a.txt"))).mtimeMs);
    assert.equal(sourceMs, Math.floor(when));

    // Files keep the millisecond the comparison engines read.
    await copyItem(path.join(left, "a.txt"), path.join(right, "a.txt"), right);
    assert.equal(await readFile(path.join(right, "a.txt"), "utf8"), "left a");
    assert.equal(Math.floor((await stat(path.join(right, "a.txt"))).mtimeMs), sourceMs);
    // Folders merge: files are replaced, new subfolders created, other files kept.
    const reports: number[] = [];
    await copyItem(path.join(left, "dir"), path.join(right, "dir"), right, { report: files => reports.push(files), cancelled: () => false });
    assert.equal(await readFile(path.join(right, "dir", "changed.txt"), "utf8"), "new");
    assert.equal(await readFile(path.join(right, "dir", "sub", "deep.txt"), "utf8"), "deep");
    assert.equal(await readFile(path.join(right, "dir", "right-only.txt"), "utf8"), "kept");
    assert.deepEqual(reports, [1, 2]);
    await copyItem(path.join(left, "dir", "sub"), path.join(right, "only-left", "sub"), right);
    assert.equal(await readFile(path.join(right, "only-left", "sub", "deep.txt"), "utf8"), "deep", "missing parent folders are created");

    await mkdir(path.join(right, "kind"));
    await writeFile(path.join(left, "kind"), "a file");
    await assert.rejects(copyItem(path.join(left, "kind"), path.join(right, "kind"), right), /is a folder; CompareCraft doesn't replace a folder with a file/);
    await assert.rejects(copyItem(path.join(left, "dir"), path.join(right, "a.txt"), right), /is a file; CompareCraft doesn't replace a file with a folder/);
    await assert.rejects(copyItem(path.join(left, "dir"), path.join(right, "dir2"), right, { report: () => {}, cancelled: () => true }), /cancelled/);
    await assert.rejects(readdir(path.join(right, "dir2")), /ENOENT/);

    if (process.platform !== "win32") {
      const outside = path.join(root, "outside");
      await mkdir(outside);
      await symlink(outside, path.join(right, "escape"));
      await assert.rejects(copyItem(path.join(left, "a.txt"), path.join(right, "escape", "a.txt"), right), /outside .* through a symbolic link/);
      await assert.rejects(copyItem(path.join(left, "dir"), path.join(right, "escape"), right), /outside .* through a symbolic link/);
      await symlink(path.join(outside, "target.txt"), path.join(right, "link.txt"));
      await assert.rejects(copyItem(path.join(left, "a.txt"), path.join(right, "link.txt"), right), /symbolic link, which CompareCraft doesn't copy over/);
      assert.deepEqual(await readdir(outside), []);
      // Linked source files are copied as files, like the desktop app; linked source folders are refused.
      await symlink(path.join(left, "a.txt"), path.join(left, "a-link.txt"));
      await copyItem(path.join(left, "a-link.txt"), path.join(right, "a-link.txt"), right);
      assert.equal((await lstat(path.join(right, "a-link.txt"))).isFile(), true);
      await symlink(path.join(left, "dir"), path.join(left, "dir-link"));
      await assert.rejects(copyItem(path.join(left, "dir-link"), path.join(right, "dir-link"), right), /symbolic link to a folder/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("file pairs pick the view of the first existing file; text and folders stay text", () => {
  const file = (kind: string, exists = true) => ({ exists, isDir: false, kind });
  assert.equal(pairViewKind([file("hex"), file("text")]), "hex");
  assert.equal(pairViewKind([file("text", false), file("picture")]), "picture");
  assert.equal(pairViewKind([file("table"), file("table")]), "table");
  assert.equal(pairViewKind([file("text"), file("hex")]), undefined);
  assert.equal(pairViewKind([{ exists: true, isDir: true, kind: "folder" }, file("hex")]), undefined);
  assert.equal(pairViewKind([file("hex", false), file("hex", false)]), undefined);
});

test("bytes and pictures are read like the desktop commands", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "cc-view-"));
  try {
    const bin = path.join(dir, "data.bin");
    await writeFile(bin, Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]));
    assert.deepEqual([...Buffer.from(await readBytes(files, bin, 2, 3), "base64")], [2, 3, 4]);
    assert.deepEqual([...Buffer.from(await readBytes(files, bin, 6, 100), "base64")], [6, 7]);
    assert.equal(await readBytes(files, bin, 100, 10), "");
    await truncate(bin, MAX_READ_BYTES + 10);
    assert.equal(Buffer.from(await readBytes(files, bin, 0, MAX_READ_BYTES * 2), "base64").length, MAX_READ_BYTES);
    await assert.rejects(readBytes(files, path.join(dir, "missing.bin"), 0, 1));

    const jpg = path.join(dir, "photo.JPEG");
    await writeFile(jpg, "abc");
    assert.deepEqual(await readDataUrl(files, jpg), { url: "data:image/jpeg;base64,YWJj", size: 3 });
    const other = path.join(dir, "x.tga");
    await writeFile(other, "abc");
    assert.match((await readDataUrl(files, other)).url, /^data:application\/octet-stream;base64,/);
    await assert.rejects(readDataUrl(files, jpg, 2), /too large/);
    await assert.rejects(readDataUrl(files, dir), /not a file/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("desktop fallbacks request the matching viewer type", () => {
  assert.deepEqual(desktopViewArguments("hex", [a, b]), ["-fv=hex", "--", a, b]);
  assert.deepEqual(desktopViewArguments("patch", [a]), ["-fv=patch", "--", a]);
  assert.deepEqual(desktopViewArguments("bogus", [a, b]), ["--", a, b]);
});

test("persisted and webview specs are validated before use", () => {
  assert.deepEqual(parseSpec({ paths: [a, b] }), { paths: [a, b], titles: [], readOnly: [], options: {} });
  assert.deepEqual(parseSpec({ paths: ["", b], titles: ["HEAD", null], readOnly: [true], options: { content: [["x"], null] }, restore: [null, ["y"]] }),
    { paths: ["", b], titles: ["HEAD", null], readOnly: [true], options: { content: [["x"], null] }, restore: [null, ["y"]] });
  for (const bad of [null, [], { paths: "a" }, { paths: ["relative.txt"] }, { paths: [a, b, a] }, { paths: [a], titles: [1] },
    { paths: [a], readOnly: ["yes"] }, { paths: [a], options: [] }, { paths: [a], restore: [["x"]] }, { paths: [a], restore: [[1], null] }]) {
    assert.throws(() => parseSpec(bad), Error, JSON.stringify(bad));
  }
});

test("line splitting and joining round-trip text exactly", () => {
  for (const [text, eol] of [["", "\n"], ["\n", "\n"], ["a", "\n"], ["a\n", "\n"], ["a\nb", "\n"], ["a\r\nb\r\n", "\r\n"], ["a\n\n", "\n"]] as const) {
    const file = textFileFromBuffer(a, text, eol, { size: 0, modified: null, readOnly: false });
    assert.equal(joinLines(file.lines, eol, file.finalNewline), text, JSON.stringify(text));
  }
  assert.deepEqual(splitLines("a\r\nb\rc\n"), ["a", "b", "c"]);
  assert.equal(joinLines([], "\n", true), "");
  const file = textFileFromBuffer(a, "x\r\n", "\r\n", { size: 3, modified: 5, readOnly: true });
  assert.deepEqual([file.eol, file.finalNewline, file.encoding, file.binary, file.readOnly, file.modified], ["CRLF", true, "UTF-8", false, true, 5]);
});

test("the document guard rejects saves over text changed after load", () => {
  const guard = new DocumentGuard();
  guard.remember(a, "one");
  assert.ok(guard.has(a));
  assert.doesNotThrow(() => guard.assertUnchanged(a, "one"));
  assert.throws(() => guard.assertUnchanged(a, "two"), ConflictError);
  assert.deepEqual(guard.changed(a, "two"), [a]);
  assert.deepEqual(guard.changed(a, "one"), []);
  assert.deepEqual(guard.changed(b, "anything"), []);
  if (process.platform === "win32") assert.throws(() => guard.assertUnchanged(a.toUpperCase(), "two"), ConflictError);
  guard.remember(a, "two");
  assert.doesNotThrow(() => guard.assertUnchanged(a, "two"));
  guard.forget(a);
  assert.equal(guard.has(a), false);
  assert.deepEqual(guard.paths(), []);
});

test("dialog filters, unsupported commands, and titles", () => {
  assert.deepEqual(dialogFilters([{ name: "Text", extensions: ["txt", "md"] }, { name: 1 }, "x"]), { Text: ["txt", "md"] });
  assert.equal(dialogFilters("x"), undefined);
  assert.equal(dialogFilters([]), undefined);
  assert.match(unsupportedCommand("compare_folders").message, /compare_folders.*not available/);
  assert.equal(titleOf({ paths: [a, b], titles: [], readOnly: [], options: {} }), "a.txt ↔ b.txt");
  assert.equal(titleOf({ paths: ["", a], titles: ["a.txt", null], readOnly: [], options: {} }), "a.txt");
});

test("controller inputs become live files or read-only content sides", async () => {
  const loaded: string[] = [];
  const disk = async (file: string) => { loaded.push(file); return ["disk"]; };
  assert.deepEqual(await specFromInputs([{ kind: "path", path: a }, { kind: "path", path: b, title: "B" }], disk),
    { paths: [a, b], titles: [null, "B"], readOnly: [false, false], options: {} });
  assert.deepEqual(await specFromInputs([
    { kind: "path", path: a, title: "a.txt (saved on disk)", readOnly: true },
    { kind: "content", name: "a.txt", title: "a.txt (buffer)", content: "x\ny\n" }
  ], disk), {
    paths: ["", ""], titles: ["a.txt (saved on disk)", "a.txt (buffer)"], readOnly: [true, true], options: { content: [["disk"], ["x", "y"]] }
  });
  assert.deepEqual(loaded, [a]);
  await assert.rejects(specFromInputs([{ kind: "path", path: a }], disk), /two sides/);
  await assert.rejects(specFromInputs([{ kind: "path", path: "rel.txt" }, { kind: "path", path: b }], disk), /absolute/);
});

test("merge specs carry three read-only sides and a writable result", async () => {
  const disk = async () => ["disk"];
  const out = path.resolve("result.txt");
  const spec = await specFromInputs([
    { kind: "content", name: "r.txt", title: "Current", content: "c\n" },
    { kind: "content", name: "r.txt", title: "Incoming", content: "i\n" },
    { kind: "content", name: "r.txt",     title: "Base", content: "b\n" },
    { kind: "path", path: out, title: "Result" }
  ], disk);
  assert.deepEqual(spec, {
    kind: "merge", paths: ["", "", "", out], titles: ["Current", "Incoming", "Base", "Result"],
    readOnly: [true, true, true, false], options: { content: [["c"], ["i"], ["b"]] }
  });
  assert.deepEqual(parseSpec(spec), spec);
  assert.equal(titleOf(spec), "Merge: result.txt");
  const sides = spec.options.content as string[][];
  await assert.rejects(specFromInputs([
    { kind: "content", name: "r", title: "x", content: "" }, { kind: "content", name: "r", title: "x", content: "" },
    { kind: "content", name: "r", title: "x", content: "" }, { kind: "path", path: out, readOnly: true }
  ], disk), /writable result/);
  assert.ok(sides.length === 3);
  for (const bad of [
    { kind: "merge", paths: ["", "", "", ""] }, { kind: "merge", paths: ["", "", ""] }, { kind: "merge", paths: [a, b, a, b, a] },
    { kind: "other", paths: [a] }, { kind: "merge", paths: ["", "", "", out], options: { content: [[1]] } },
    { kind: "merge", paths: ["", "", "", out], output: [1] }
  ]) assert.throws(() => parseSpec(bad), Error, JSON.stringify(bad));
  assert.deepEqual(parseSpec({ ...spec, output: ["merged"] }).output, ["merged"]);
  assert.equal(parseSpec({ paths: [a, b], output: ["x"] }).kind, undefined);
});
