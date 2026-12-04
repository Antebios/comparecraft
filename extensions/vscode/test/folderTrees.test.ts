import assert from "node:assert/strict";
import { test } from "node:test";
import { UnavailableError } from "../src/errors";
import type { EntryType, FileAccess, FileInfo } from "../src/fileAccess";
import { crc32, listTree, pairVerdicts, placePlan, refreshTree, type FolderTree } from "../src/folderTrees";

/** Files and folders in memory under `mem:` URIs (a one-letter scheme would be a drive letter on Windows); counts reads. */
function memory(items: Record<string, string | null>, mtime = 1000) {
  const reads: string[] = [];
  const files = new Map(Object.entries(items).map(([path, text]) => [path, text]));
  const access: FileAccess = {
    isLocal: () => false,
    async stat(path): Promise<FileInfo | undefined> {
      if (files.has(path)) {
        const text = files.get(path);
        return text === null ? { type: "folder", size: 0, mtime, readOnly: false } : { type: "file", size: text!.length, mtime, readOnly: false };
      }
      return undefined;
    },
    async list(path): Promise<[string, EntryType][]> {
      const prefix = `${path}/`;
      return [...files].filter(([item]) => item.startsWith(prefix) && !item.slice(prefix.length).includes("/"))
        .map(([item, text]) => [item.slice(prefix.length), text === null ? "folder" : "file"]);
    },
    async readFile(path) {
      reads.push(path);
      return new TextEncoder().encode(files.get(path) ?? "");
    },
    read: async () => new Uint8Array(),
    create: async () => undefined,
    realpath: async path => path
  };
  return { access, reads, files };
}

const quiet = { report: () => undefined, cancelled: () => false };

test("folders are listed as snapshot trees, within limits", async () => {
  const { access } = memory({ "mem:/l": null, "mem:/l/a.txt": "aa", "mem:/l/sub": null, "mem:/l/sub/b.txt": "b", "mem:/l/sub/deep": null });
  const tree = await listTree(access, "mem:/l", quiet, 42, { crc: true });
  assert.deepEqual([tree.format, tree.root, tree.created], ["comparecraft-snapshot", "mem:/l", 42]);
  assert.deepEqual(tree.entries.map(entry => [entry.rel, entry.dir, entry.size]).sort(), [["a.txt", false, 2], ["sub", true, 0], ["sub/b.txt", false, 1], ["sub/deep", true, 0]]);
  assert.equal(tree.entries.find(entry => entry.rel === "a.txt")?.crc, crc32(new TextEncoder().encode("aa")));
  await assert.rejects(listTree(access, "mem:/l", quiet, 0, { limits: { maxFiles: 1, maxDepth: 64 } }), (error: unknown) => error instanceof UnavailableError && /more than 1 files/.test(error.message));
  await assert.rejects(listTree(access, "mem:/l", quiet, 0, { limits: { maxFiles: 10, maxDepth: 1 } }), /levels deep/);
  await assert.rejects(listTree(access, "mem:/l", { report: () => undefined, cancelled: () => true }, 0), /cancelled/);
  // Refreshing items lists them again.
  access.stat = (original => async (path: string) => (path === "mem:/l/sub/b.txt" ? { type: "file", size: 9, mtime: 5, readOnly: false } : original(path)))(access.stat.bind(access));
  const refreshed = await refreshTree(access, tree, ["sub"], quiet);
  assert.deepEqual(refreshed.entries.filter(entry => entry.rel.startsWith("sub")).map(entry => [entry.rel, entry.size]).sort(), [["sub", 0], ["sub/b.txt", 9], ["sub/deep", 0]]);
});

test("contents are compared per pair: bytes for CRC and binary criteria, the rules verdict for rules", async () => {
  const { access, reads } = memory({
    "mem:/l": null, "mem:/r": null, "mem:/l/x": null, "mem:/r/y": null,
    "mem:/l/same.txt": "same", "mem:/r/same.txt": "same",
    "mem:/l/size.txt": "short", "mem:/r/size.txt": "longer text",
    "mem:/l/ws.txt": "a  b", "mem:/r/ws.txt": "a b",
    "mem:/l/Case.TXT": "c", "mem:/r/case.txt": "c",
    "mem:/l/x/moved.txt": "m", "mem:/r/y/moved.txt": "m",
    "mem:/l/only.txt": "o"
  });
  const [l, r] = [await listTree(access, "mem:/l", quiet, 0), await listTree(access, "mem:/r", quiet, 0)];
  const rules = (a: Uint8Array, b: Uint8Array) => (new TextDecoder().decode(a).replace(/\s+/g, " ") === new TextDecoder().decode(b).replace(/\s+/g, " ") ? 12 : 13);
  assert.deepEqual(await pairVerdicts(access, l, r, "timesize", {}, rules, quiet), {});
  const binary = await pairVerdicts(access, l, r, "binary", {}, rules, quiet);
  assert.deepEqual(binary, { "same.txt": 1, "size.txt": 11, "ws.txt": 11 });
  assert.ok(!reads.some(path => path.endsWith("size.txt")), "different sizes need no reading");
  assert.deepEqual(await pairVerdicts(access, l, r, "rules", {}, rules, quiet), { "same.txt": 12, "size.txt": 13, "ws.txt": 12 });
  // Names compared without case, and unique names without folder structure, pair up too.
  assert.deepEqual(Object.keys(await pairVerdicts(access, l, r, "crc", { ignoreCase: true, flatten: true }, rules, quiet)).sort(), ["Case.TXT", "same.txt", "size.txt", "ws.txt", "x/moved.txt"]);
  assert.deepEqual(Object.keys(await pairVerdicts(access, l, r, "crc", { rels: ["ws.txt"] }, rules, quiet)), ["ws.txt"]);
});

test("sync plans of listed trees name the compared folders", () => {
  const plan = placePlan([
    { op: "copy", from: "/@left/sub/a b.txt", to: "/@right/sub/a b.txt", rel: "sub/a b.txt", dir: false, size: 1 },
    { op: "delete", to: "/@right/gone", rel: "gone", dir: true, size: 0 }
  ], "vscode-vfs://github/o/r/left", "vscode-vfs://github/o/r/right");
  assert.deepEqual(plan.map(action => [action.from, action.to]), [
    ["vscode-vfs://github/o/r/left/sub/a%20b.txt", "vscode-vfs://github/o/r/right/sub/a%20b.txt"],
    [undefined, "vscode-vfs://github/o/r/right/gone"]
  ]);
  assert.throws(() => placePlan([{ to: "/elsewhere/x" }], "a", "b"), /Unexpected sync plan path/);
});

test("CRC-32 matches the engine's", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array()), 0);
});
