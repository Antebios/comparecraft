/**
 * Where deleted items go on the extension host's disk:
 *
 * - Local windows: VS Code's own trash (the Windows Recycle Bin, macOS Trash or Linux trash).
 * - Windows hosts in remote windows (Remote-SSH, tunnels): the Recycle Bin, through Windows PowerShell and
 *   the shell's IFileOperation, which aborts items that can't be recycled instead of deleting them.
 * - WSL: items on Windows drives go to the Windows Recycle Bin the same way, through WSL interop; items in the
 *   distribution's own file system go to its home trash.
 * - Other Linux and Unix hosts: the freedesktop home trash, for items on its file system.
 * - macOS hosts in remote windows: none.
 *
 * `false` from a trash means "not trashed, nothing changed"; the host then asks before deleting permanently.
 * Node extension hosts only.
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { lstat, mkdir, open, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

export type TrashMethod = "vscode" | "windows" | "wsl" | "xdg" | "none";

export interface TrashEnvironment {
  /** A VS Code window on this computer (not a remote window, not a browser). */
  readonly localWindow: boolean;
  readonly platform: NodeJS.Platform;
  /** Running in a WSL distribution. */
  readonly wsl: boolean;
}

/** Which trash serves deleted items on this extension host. */
export function trashMethod(env: TrashEnvironment): TrashMethod {
  if (env.localWindow) return "vscode";
  if (env.platform === "win32") return "windows";
  if (env.wsl) return "wsl";
  if (env.platform === "darwin") return "none";
  return "xdg";
}

export const isWsl = (): boolean => process.platform === "linux" && (/microsoft/i.test(os.release()) || Boolean(process.env.WSL_DISTRO_NAME));

const exists = (file: string) => lstat(file).then(() => true, () => false);

/** The freedesktop.org home trash folder: `$XDG_DATA_HOME/Trash`, by default `~/.local/share/Trash`. */
export function homeTrash(env: NodeJS.ProcessEnv = process.env): string {
  const data = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(os.homedir(), ".local", "share");
  return path.join(data, "Trash");
}

const pad = (n: number) => String(n).padStart(2, "0");
const localTime = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

/**
 * Moves `file` to the freedesktop home trash (Trash specification 1.0): the item to `files/`, a `.trashinfo`
 * with its original path and the deletion time to `info/`. Only items on the trash's file system are
 * trashed (others would need copying); false for those.
 */
export async function xdgTrash(file: string, trash = homeTrash(), now = new Date()): Promise<boolean> {
  const item = await lstat(file);
  let existing = trash;
  while (!(await exists(existing)) && path.dirname(existing) !== existing) existing = path.dirname(existing);
  if ((await stat(existing)).dev !== item.dev) return false;
  const files = path.join(trash, "files"), info = path.join(trash, "info");
  await mkdir(files, { recursive: true, mode: 0o700 });
  await mkdir(info, { recursive: true, mode: 0o700 });
  if ((await stat(files)).dev !== item.dev) return false;
  const original = path.resolve(file);
  const base = path.basename(original);
  const record = `[Trash Info]\nPath=${original.split("/").map(encodeURIComponent).join("/")}\nDeletionDate=${localTime(now)}\n`;
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}.${n}`;
    const infoFile = path.join(info, `${name}.trashinfo`);
    // The exclusively created .trashinfo reserves the name (Trash specification).
    let handle;
    try {
      handle = await open(infoFile, "wx", 0o600);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") continue;
      throw error;
    }
    try {
      if (await exists(path.join(files, name))) {
        await handle.close();
        await rm(infoFile, { force: true });
        continue;
      }
      await handle.writeFile(record);
      await handle.close();
      await rename(original, path.join(files, name));
      return true;
    } catch (error) {
      await handle.close().catch(() => undefined);
      await rm(infoFile, { force: true });
      if (error instanceof Error && "code" in error && error.code === "EXDEV") return false;
      throw error;
    }
  }
}

// IFileOperation with a progress sink that aborts deletes the shell would do permanently, as Electron's
// shell.trashItem does. C# 5: Windows PowerShell 5.1 compiles Add-Type code with the .NET Framework compiler.
const RECYCLE_SOURCE = String.raw`
using System;
using System.Runtime.InteropServices;

namespace CompareCraft {
  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem ppsi);
    void GetDisplayName(uint sigdnName, out IntPtr ppszName);
    void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
    void Compare(IShellItem psi, uint hint, out int piOrder);
  }

  [ComImport, Guid("04b0f1a7-9490-44bc-96e1-4296a31252e2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IFileOperationProgressSink {
    [PreserveSig] int StartOperations();
    [PreserveSig] int FinishOperations(int hrResult);
    [PreserveSig] int PreRenameItem(uint dwFlags, IShellItem psiItem, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName);
    [PreserveSig] int PostRenameItem(uint dwFlags, IShellItem psiItem, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName, int hrRename, IShellItem psiNewlyCreated);
    [PreserveSig] int PreMoveItem(uint dwFlags, IShellItem psiItem, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName);
    [PreserveSig] int PostMoveItem(uint dwFlags, IShellItem psiItem, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName, int hrMove, IShellItem psiNewlyCreated);
    [PreserveSig] int PreCopyItem(uint dwFlags, IShellItem psiItem, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName);
    [PreserveSig] int PostCopyItem(uint dwFlags, IShellItem psiItem, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName, int hrCopy, IShellItem psiNewlyCreated);
    [PreserveSig] int PreDeleteItem(uint dwFlags, IShellItem psiItem);
    [PreserveSig] int PostDeleteItem(uint dwFlags, IShellItem psiItem, int hrDelete, IShellItem psiNewlyCreated);
    [PreserveSig] int PreNewItem(uint dwFlags, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName);
    [PreserveSig] int PostNewItem(uint dwFlags, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName, [MarshalAs(UnmanagedType.LPWStr)] string pszTemplateName, uint dwFileAttributes, int hrNew, IShellItem psiNewItem);
    [PreserveSig] int UpdateProgress(uint iWorkTotal, uint iWorkSoFar);
    [PreserveSig] int ResetTimer();
    [PreserveSig] int PauseTimer();
    [PreserveSig] int ResumeTimer();
  }

  // Only the methods CompareCraft calls are typed; the others keep their vtable slots.
  [ComImport, Guid("947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IFileOperation {
    uint Advise(IFileOperationProgressSink pfops);
    void Unadvise(uint dwCookie);
    void SetOperationFlags(uint dwOperationFlags);
    void SetProgressMessage(IntPtr pszMessage);
    void SetProgressDialog(IntPtr popd);
    void SetProperties(IntPtr pproparray);
    void SetOwnerWindow(IntPtr hwndOwner);
    void ApplyPropertiesToItem(IntPtr psiItem);
    void ApplyPropertiesToItems(IntPtr punkItems);
    void RenameItem(IntPtr psiItem, IntPtr pszNewName, IntPtr pfopsItem);
    void RenameItems(IntPtr pUnkItems, IntPtr pszNewName);
    void MoveItem(IntPtr psiItem, IntPtr psiDestinationFolder, IntPtr pszNewName, IntPtr pfopsItem);
    void MoveItems(IntPtr punkItems, IntPtr psiDestinationFolder);
    void CopyItem(IntPtr psiItem, IntPtr psiDestinationFolder, IntPtr pszCopyName, IntPtr pfopsItem);
    void CopyItems(IntPtr punkItems, IntPtr psiDestinationFolder);
    void DeleteItem(IShellItem psiItem, IFileOperationProgressSink pfopsItem);
    void DeleteItems(IntPtr punkItems);
    void NewItem(IntPtr psiDestinationFolder, uint dwFileAttributes, IntPtr pszName, IntPtr pszTemplateName, IntPtr pfopsItem);
    void PerformOperations();
    [return: MarshalAs(UnmanagedType.Bool)] bool GetAnyOperationsAborted();
  }

  [ComVisible(true)]
  public class RecycleOnlySink : IFileOperationProgressSink {
    public bool Refused;
    public int StartOperations() { return 0; }
    public int FinishOperations(int hrResult) { return 0; }
    public int PreRenameItem(uint dwFlags, IShellItem psiItem, string pszNewName) { return 0; }
    public int PostRenameItem(uint dwFlags, IShellItem psiItem, string pszNewName, int hrRename, IShellItem psiNewlyCreated) { return 0; }
    public int PreMoveItem(uint dwFlags, IShellItem psiItem, IShellItem psiDestinationFolder, string pszNewName) { return 0; }
    public int PostMoveItem(uint dwFlags, IShellItem psiItem, IShellItem psiDestinationFolder, string pszNewName, int hrMove, IShellItem psiNewlyCreated) { return 0; }
    public int PreCopyItem(uint dwFlags, IShellItem psiItem, IShellItem psiDestinationFolder, string pszNewName) { return 0; }
    public int PostCopyItem(uint dwFlags, IShellItem psiItem, IShellItem psiDestinationFolder, string pszNewName, int hrCopy, IShellItem psiNewlyCreated) { return 0; }
    public int PreDeleteItem(uint dwFlags, IShellItem psiItem) {
      // TSF_DELETE_RECYCLE_IF_POSSIBLE: without it the shell would delete the item permanently.
      if ((dwFlags & 0x80) == 0) { Refused = true; return unchecked((int)0x80004004); }
      return 0;
    }
    public int PostDeleteItem(uint dwFlags, IShellItem psiItem, int hrDelete, IShellItem psiNewlyCreated) { return 0; }
    public int PreNewItem(uint dwFlags, IShellItem psiDestinationFolder, string pszNewName) { return 0; }
    public int PostNewItem(uint dwFlags, IShellItem psiDestinationFolder, string pszNewName, string pszTemplateName, uint dwFileAttributes, int hrNew, IShellItem psiNewItem) { return 0; }
    public int UpdateProgress(uint iWorkTotal, uint iWorkSoFar) { return 0; }
    public int ResetTimer() { return 0; }
    public int PauseTimer() { return 0; }
    public int ResumeTimer() { return 0; }
  }

  public static class RecycleBin {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(
      [In, MarshalAs(UnmanagedType.LPWStr)] string pszPath,
      [In] IntPtr pbc,
      [In, MarshalAs(UnmanagedType.LPStruct)] Guid riid,
      [Out, MarshalAs(UnmanagedType.Interface, IidParameterIndex = 2)] out IShellItem ppv);

    // FOF_SILENT | FOF_NOCONFIRMATION | FOF_NOCONFIRMMKDIR | FOF_NOERRORUI | FOFX_EARLYFAILURE
    // | FOFX_RECYCLEONDELETE | FOFX_ADDUNDORECORD
    const uint Flags = 0x0004 | 0x0010 | 0x0200 | 0x0400 | 0x00100000 | 0x00080000 | 0x20000000;

    // Null when the item is in the Recycle Bin, else why not; nothing is deleted permanently.
    public static string Recycle(string path) {
      IFileOperation operation = (IFileOperation)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("3ad05575-8857-4850-9277-11b85bdb8e09")));
      IShellItem item = null;
      try {
        operation.SetOperationFlags(Flags);
        SHCreateItemFromParsingName(path, IntPtr.Zero, typeof(IShellItem).GUID, out item);
        RecycleOnlySink sink = new RecycleOnlySink();
        operation.DeleteItem(item, sink);
        try {
          operation.PerformOperations();
        } catch (COMException error) {
          return sink.Refused ? "It can't be moved to the Recycle Bin." : error.Message;
        }
        if (sink.Refused || operation.GetAnyOperationsAborted()) return "It can't be moved to the Recycle Bin.";
        return null;
      } finally {
        // Released here: finalizers can't reach this thread's COM objects while it waits for the next path.
        if (item != null) Marshal.ReleaseComObject(item);
        Marshal.ReleaseComObject(operation);
      }
    }
  }
}
`;

// A line protocol over stdin/stdout: a path per line in, "1" or "0 <reason>" per line out.
const RECYCLE_SCRIPT = `
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding -ArgumentList $false
$reader = New-Object System.IO.StreamReader -ArgumentList ([Console]::OpenStandardInput()), $utf8
$writer = New-Object System.IO.StreamWriter -ArgumentList ([Console]::OpenStandardOutput()), $utf8
$writer.AutoFlush = $true
try {
  Add-Type -Language CSharp -TypeDefinition @'
${RECYCLE_SOURCE}
'@
} catch {
  $writer.WriteLine('E ' + ($_.Exception.Message -replace '\\s+', ' '))
  exit 1
}
$writer.WriteLine('READY')
while ($null -ne ($line = $reader.ReadLine())) {
  try { $reason = [CompareCraft.RecycleBin]::Recycle($line) } catch { $reason = $_.Exception.Message }
  if ($null -eq $reason) { $writer.WriteLine('1') } else { $writer.WriteLine('0 ' + ($reason -replace '\\s+', ' ')) }
}
`;

/** Windows PowerShell arguments that run the Recycle Bin script. */
export const recycleArguments = (): string[] => [
  "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
  "-EncodedCommand", Buffer.from(RECYCLE_SCRIPT, "utf16le").toString("base64")
];

/**
 * The Windows Recycle Bin through one Windows PowerShell process, started on first use and ended after a
 * quiet minute. Paths are Windows paths. If PowerShell can't run the script (Constrained Language Mode, WSL
 * interop turned off), every item reports false.
 */
export class WindowsRecycleBin {
  private process: ChildProcessWithoutNullStreams | undefined;
  private ready: Promise<boolean> | undefined;
  private readonly waiting: ((line: string | undefined) => void)[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private idle: ReturnType<typeof setTimeout> | undefined;
  private broken = false;

  /** `executables` are tried in order (WSL: on PATH, then the usual absolute path). */
  constructor(private readonly executables: readonly string[], private readonly log: (line: string) => void = () => undefined) {}

  recycle(windowsPath: string): Promise<boolean> {
    const run = this.queue.then(() => this.request(windowsPath));
    this.queue = run.catch(() => undefined);
    return run;
  }

  dispose(): void {
    clearTimeout(this.idle);
    this.process?.stdin.end();
    this.process = undefined;
    this.ready = undefined;
  }

  private async request(windowsPath: string): Promise<boolean> {
    clearTimeout(this.idle);
    if (this.broken || /[\r\n]/.test(windowsPath)) return false;
    if (!(await this.start())) return false;
    const answer = new Promise<string | undefined>(resolve => this.waiting.push(resolve));
    this.process!.stdin.write(`${windowsPath}\n`);
    const line = await answer;
    this.idle = setTimeout(() => this.dispose(), 60_000);
    if (line === "1") return true;
    this.log(`Recycle Bin: ${windowsPath} wasn't recycled: ${line?.slice(2) ?? "Windows PowerShell ended"}`);
    return false;
  }

  private start(): Promise<boolean> {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      for (const executable of this.executables) {
        const started = await this.launch(executable);
        if (started) return true;
      }
      this.broken = true;
      return false;
    })();
    return this.ready;
  }

  private launch(executable: string): Promise<boolean> {
    return new Promise(resolve => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(executable, recycleArguments(), { windowsHide: true, stdio: "pipe" });
      } catch (error) {
        this.log(`Recycle Bin: can't start ${executable}: ${error instanceof Error ? error.message : String(error)}`);
        return resolve(false);
      }
      let settled = false;
      const settle = (value: boolean) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(value);
        }
      };
      const timer = setTimeout(() => {
        this.log("Recycle Bin: Windows PowerShell didn't start in time.");
        child.kill();
        settle(false);
      }, 30_000);
      child.on("error", error => {
        this.log(`Recycle Bin: can't start ${executable}: ${error.message}`);
        settle(false);
      });
      child.on("exit", () => {
        for (const resolve of this.waiting.splice(0)) resolve(undefined);
        if (this.process === child) {
          this.process = undefined;
          this.ready = undefined;
        }
        settle(false);
      });
      child.stderr.on("data", () => undefined);
      const lines = createInterface({ input: child.stdout });
      lines.on("line", line => {
        if (!settled) {
          if (line === "READY") {
            this.process = child;
            settle(true);
          } else if (line.startsWith("E ")) {
            this.log(`Recycle Bin: Windows PowerShell can't run the Recycle Bin script: ${line.slice(2)}`);
          }
          return;
        }
        this.waiting.shift()?.(line);
      });
    });
  }
}

/** The Windows path of a WSL path (`wslpath -w`), or undefined. */
export function wslWindowsPath(file: string): Promise<string | undefined> {
  return new Promise(resolve => execFile("wslpath", ["-w", file], { timeout: 10_000 }, (error, stdout) => resolve(error ? undefined : stdout.trim() || undefined)));
}

/** Windows drives (C:\...) and network shares; not the WSL distribution's own file system. */
export const isWindowsDrivePath = (windowsPath: string): boolean =>
  /^[A-Za-z]:\\/.test(windowsPath) || (/^\\\\[^\\]+\\/.test(windowsPath) && !/^\\\\(wsl\$|wsl\.localhost)\\/i.test(windowsPath));

export interface DiskTrash {
  readonly method: TrashMethod;
  /** Moves `file` to a trash; false when it can't go to one here. */
  trash(file: string): Promise<boolean>;
  dispose(): void;
}

/** The trash for this extension host. `vscodeTrash` is VS Code's own trash, used in local windows. */
export function createDiskTrash(
  env: TrashEnvironment, vscodeTrash: (file: string) => Promise<boolean>, log: (line: string) => void = () => undefined,
  windowsPathOf: (file: string) => Promise<string | undefined> = wslWindowsPath
): DiskTrash {
  const method = trashMethod(env);
  let recycleBin: WindowsRecycleBin | undefined;
  const windows = () => (recycleBin ??= new WindowsRecycleBin(env.platform === "win32"
    ? [path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")]
    : ["powershell.exe", "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"], log));
  const xdg = (file: string) => xdgTrash(file).catch(error => {
    log(`Trash: ${file}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  });
  return {
    method,
    async trash(file) {
      switch (method) {
        case "vscode":
          return vscodeTrash(file);
        case "windows":
          return windows().recycle(path.resolve(file));
        case "wsl": {
          // wslpath names what a symbolic link points to, which the Recycle Bin would take instead of the link.
          if ((await lstat(file).catch(() => undefined))?.isSymbolicLink()) return xdg(file);
          const windowsPath = await windowsPathOf(file);
          return windowsPath && isWindowsDrivePath(windowsPath) ? windows().recycle(windowsPath) : xdg(file);
        }
        case "xdg":
          return xdg(file);
        default:
          return false;
      }
    },
    dispose() {
      recycleBin?.dispose();
    }
  };
}
