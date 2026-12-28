/**
 * VS Code's file system API for folder file operations (folderActions.ts): virtual workspaces, and every
 * folder in VS Code for the Web. Providers keep no copied modification times and have no permission bits or
 * symbolic link checks; deleted items go to a trash only where the provider has one.
 * Browser-safe.
 */
import * as vscode from "vscode";
import type { ItemStat, OpsFs } from "./folderActions";
import { toUri } from "./uris";

const notFound = (error: unknown) => error instanceof vscode.FileSystemError && error.code === "FileNotFound";

export async function providerStat(path: string): Promise<ItemStat | undefined> {
  let stat: vscode.FileStat;
  try {
    stat = await vscode.workspace.fs.stat(toUri(path));
  } catch (error) {
    if (notFound(error)) return undefined;
    throw error;
  }
  const kind = stat.type & vscode.FileType.Directory ? "folder" : stat.type & vscode.FileType.File ? "file" : "other";
  const mode = stat.permissions && stat.permissions & vscode.FilePermission.Readonly ? 0o444 : 0o666;
  if (stat.type & vscode.FileType.SymbolicLink) return { type: "link", target: kind, size: kind === "file" ? stat.size : 0, mtime: stat.mtime || null, mode };
  return { type: kind, size: kind === "file" ? stat.size : 0, mtime: stat.mtime || null, mode };
}

export function providerFs(): OpsFs {
  const fs = vscode.workspace.fs;
  return {
    lstat: providerStat,
    list: async path => (await fs.readDirectory(toUri(path))).map(([name]) => name),
    readFile: path => Promise.resolve(fs.readFile(toUri(path))),
    writeFile: (path, data) => Promise.resolve(fs.writeFile(toUri(path), data)),
    async mkdir(path) {
      if ((await providerStat(path))?.type === "folder") return;
      await fs.createDirectory(toUri(path));
    },
    copyFile: (from, to) => Promise.resolve(fs.copy(toUri(from), toUri(to), { overwrite: true })),
    rename: (from, to) => Promise.resolve(fs.rename(toUri(from), toUri(to), { overwrite: false })),
    remove: path => Promise.resolve(fs.delete(toUri(path), { recursive: true, useTrash: false })),
    async trash(path) {
      // Providers without a trash refuse before deleting anything.
      try {
        await fs.delete(toUri(path), { recursive: true, useTrash: true });
        return true;
      } catch {
        return false;
      }
    }
  };
}
