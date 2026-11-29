import { spawn } from "node:child_process";

export { comparisonArguments, DESKTOP_VIEWS, desktopViewArguments } from "./desktopArgs";

/**
 * Starts an external tool (Open With) without a shell, like the desktop app. It runs on after the extension host
 * exits; only failures to start are reported.
 */
export function startTool(program: string, args: readonly string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, [...args], { shell: false, detached: true, stdio: "ignore", cwd });
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
    child.once("error", error => {
      // Node refuses batch files without a shell (CVE-2024-27980).
      const batch = process.platform === "win32" && /\.(cmd|bat)$/i.test(program) ? " Batch files (.cmd, .bat) need a shell, which external tools don't use; name a program (.exe) instead." : "";
      reject(new Error(`Could not start ${program}: ${error.message}.${batch}`));
    });
  });
}

/** Starts the desktop app and resolves with its process ID once spawned. */
export function launchDesktop(
  executable: string,
  args: readonly string[],
  onFailure: (error: Error) => void,
  onExit?: () => void
): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], { shell: false, windowsHide: true, stdio: "ignore" });
    let started = false;
    child.once("spawn", () => {
      started = true;
      // The user-owned desktop app must remain open after the extension shuts down.
      child.unref();
      resolve(child.pid);
    });
    child.once("error", error => {
      const failure = new Error(`Could not start CompareCraft (${executable}): ${error.message}`);
      if (started) onFailure(failure);
      else reject(failure);
    });
    child.once("exit", (code, signal) => {
      if (code !== 0) {
        onFailure(new Error(`CompareCraft exited with ${signal ? `signal ${signal}` : `code ${code}`}. See the desktop application for details.`));
      }
      onExit?.();
    });
  });
}
