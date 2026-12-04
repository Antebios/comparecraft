import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ConflictError, CopyLease, dialogFilters, DocumentGuard, joinLines, mapPlanPaths, MAX_READ_BYTES, pairViewKind, parseSpec, readBytes, readDataUrl, readExternalTools,
  reportFiles, reportOmissions, reportPage, specFromInputs, splitLines, textFileFromBuffer, titleOf, toolCommand, unsupportedCommand
} from "../src/embeddedCore";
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
  const sync = parseSpec({ kind: "sync", paths: [a, b], options: {} });
  assert.equal(sync.kind, "sync");
  assert.deepEqual(sync.readOnly, [true, true]);
  assert.equal(titleOf(sync), "Sync: a.txt ↔ b.txt");
  assert.throws(() => parseSpec({ kind: "sync", paths: [a, b], restore: [["dirty"], null] }));
  // A folder merge: left, right, an optional base and the output folder.
  const merge = parseSpec({ kind: "fmerge", paths: [a, b, "", a], options: {} });
  assert.deepEqual([merge.kind, merge.paths, merge.readOnly], ["fmerge", [a, b, "", a], [true, true, true, true]]);
  assert.equal(titleOf(merge), "Folder Merge: a.txt ↔ b.txt");
  for (const invalid of [{ kind: "fmerge", paths: [a, b] }, { kind: "fmerge", paths: [a, b, "", "relative"] }, { kind: "fmerge", paths: ["", "", "", ""] }]) {
    assert.throws(() => parseSpec(invalid));
  }
});

test("reports in VS Code tabs run no scripts and show plain text as text", () => {
  const csp = /<meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*">/;
  const html = reportPage({ html: true, title: "R", content: "<!DOCTYPE html><html><HEAD lang=\"en\"><title>R</title></head><body>x</body></html>" });
  assert.match(html, new RegExp(`^<!DOCTYPE html><html><HEAD lang="en">${csp.source}<title>`));
  assert.doesNotMatch(csp.source, /script-src/);
  assert.match(reportPage({ html: true, title: "R", content: "<p>fragment</p>" }), new RegExp(`^${csp.source}<p>fragment</p>$`));
  const text = reportPage({ html: false, title: "<T>", content: "a < b & \"c\"\n" });
  assert.match(text, csp);
  assert.match(text, /<title>&#60;T&#62;<\/title>/);
  assert.match(text, /<pre[^>]*>a &#60; b &#38; &#34;c&#34;\n<\/pre>/);
});

test("reports without the helper read the files their request names", () => {
  // A pair side held only by the viewer is "", and a selected file's missing side is null.
  assert.deepEqual(reportFiles({ type: "pair", kind: "text", left: "/a", right: "" }), ["/a"]);
  assert.deepEqual(reportFiles({ type: "files", files: [["x", "/l/x", "/r/x"], ["y", null, "/r/y"], "bad"] }), ["/l/x", "/r/x", "/r/y"]);
  assert.deepEqual(reportFiles({ type: "folder", root: {}, leftBase: "/l", rightBase: "/r" }), []);
  // Folder reports can't show what only the disk knows.
  const folder = { type: "folder" };
  assert.deepEqual(reportOmissions(folder, { options: ["display-all", "column-crc", "include-file-links"] }), ["links to file reports", "CRCs"]);
  assert.deepEqual(reportOmissions(folder, { options: ["column-size", "column-timestamp"] }), []);
  assert.deepEqual(reportOmissions({ type: "pair" }, { options: ["column-crc"] }), []);
});

test("external tools take the desktop's Open With placeholders and quoting", () => {
  const files = ["/l/a b.txt", "/l/c.txt"];
  assert.deepEqual(toolCommand(`"/opt/My Tool/tool" --diff %1 %2 '--title=%1 vs %2'`, "/l/a b.txt", "/r/a b.txt", files),
    ["/opt/My Tool/tool", "--diff", "/l/a b.txt", "/r/a b.txt", "--title=/l/a b.txt vs /r/a b.txt"]);
  // %F alone is one argument per file; inside a word it joins them.
  assert.deepEqual(toolCommand("open %F --all=%F", "", "", files), ["open", ...files, "--all=/l/a b.txt /l/c.txt"]);
  assert.deepEqual(toolCommand("   ", "/a", "/b", []), []);
  assert.deepEqual(readExternalTools([{ name: "Meld", command: "meld %1 %2" }, { name: " ", command: "x" }, { name: "No command", command: "" }, "meld", null]),
    [{ name: "Meld", command: "meld %1 %2" }]);
  assert.deepEqual(readExternalTools({ name: "Meld", command: "meld" }), []);
});

test("sync plans made on copies of virtual folders name the original folders", () => {
  const copies = [path.resolve("copies", "left"), path.resolve("copies", "right")];
  const plan = [
    { op: "copy", from: path.join(copies[0]!, "sub", "a b.txt"), to: path.join(copies[1]!, "sub", "a b.txt"), rel: "sub/a b.txt", dir: false, size: 1 },
    { op: "delete", to: path.join(copies[1]!, "only"), rel: "only", dir: true, size: 0 }
  ];
  const mapped = mapPlanPaths(plan, copies, ["vscode-vfs://github/o/r/left", "vscode-vfs://github/o/r/right"]);
  assert.deepEqual(mapped.map(action => [action.from, action.to]), [
    ["vscode-vfs://github/o/r/left/sub/a%20b.txt", "vscode-vfs://github/o/r/right/sub/a%20b.txt"],
    [undefined, "vscode-vfs://github/o/r/right/only"]
  ]);
  assert.deepEqual(mapped.map(action => [action.op, action.rel, action.size]), [["copy", "sub/a b.txt", 1], ["delete", "only", 0]]);
  // Local folders are planned in place.
  assert.deepEqual(mapPlanPaths(plan, copies, copies), plan);
});

test("a panel's folder copies: jobs take turns, and closing removes the copies once the running job ends", async () => {
  const order: string[] = [];
  const open = new CopyLease(async () => undefined);
  await Promise.all([
    open.run(async () => { order.push("a starts"); await new Promise(resolve => setTimeout(resolve, 5)); order.push("a ends"); }),
    open.run(async () => { order.push("b"); })
  ]);
  assert.deepEqual(order, ["a starts", "a ends", "b"]);

  const events: string[] = [];
  const lease = new CopyLease(async () => { events.push("copies removed"); });
  let finish!: () => void;
  const running = lease.run(async () => {
    events.push("running");
    await new Promise<void>(resolve => { finish = resolve; });
    events.push(`stop requested: ${lease.closed}`);
    return "done";
  });
  const waiting = lease.run(async () => { events.push("waiting job ran"); });
  await new Promise(resolve => setImmediate(resolve));
  const closed = lease.close();
  assert.equal(lease.close(), closed);
  const later = lease.run(async () => { events.push("later job ran"); });
  finish();
  assert.equal(await running, "done");
  await assert.rejects(waiting, { name: "CancelledError" });
  await assert.rejects(later, { name: "CancelledError" });
  await closed;
  assert.deepEqual(events, ["running", "stop requested: true", "copies removed"]);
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
  assert.deepEqual(desktopViewArguments("text", [a, b], { titles: ["Left\nrevision", "Working copy"], readOnly: [true, false] }),
    ["-fv=text", "-title1=Left revision", "-ro1", "-title2=Working copy", "--", a, b]);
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
