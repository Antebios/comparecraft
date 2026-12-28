import { hostTools, message, openPath, opensInOS, revealItemInDir, revealsInOS, runHostTool } from "../host";
import { api, errText } from "../api";
import { IS_MAC, type Command } from "../commands";
import { settings } from "../settings";

/** Which half of a two-sided element the pointer event landed on. */
export const sideOf = (e: MouseEvent): 0 | 1 => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return e.clientX < r.left + r.width / 2 ? 0 : 1;
};

const showError = (msg: string) => void message(msg, { kind: "error", title: "CompareCraft" });

/** "Open with Default Application" and "Show in File Manager" for the file returned by `path`. */
export function externalCommands(path: () => string | undefined, report: (msg: string) => void = showError, group = "ext"): Command[] {
  const wrap = (f: (p: string) => Promise<void>) => async () => {
    const p = path();
    if (!p) return;
    try {
      await f(p);
    } catch (err) {
      report(errText(err));
    }
  };
  return [
    {
      id: "open-default", menu: "File", group, label: "Open with Default Application", enabled: () => !!path(), run: wrap((p) => openPath(p)),
      // Where this computer's applications can't open the file (remote, virtual, browser, Restricted Mode), VS Code does.
      caption: () => (opensInOS() ? "Open with Default Application" : "Open in VS Code"),
    },
    {
      id: "reveal", menu: "File", group, label: IS_MAC ? "Reveal in Finder" : "Show in File Manager", enabled: () => !!path(), run: wrap(revealItemInDir),
      // Files of a remote host, virtual workspace or browser VS Code are shown in VS Code's Explorer instead.
      caption: () => (revealsInOS() ? (IS_MAC ? "Reveal in Finder" : "Show in File Manager") : "Reveal in Explorer View"),
    },
  ];
}

/** A user-defined Open With application. `run` resolves with the command line it started. */
export interface OpenWithTool {
  readonly name: string;
  run(left: string, right: string, files: readonly string[]): Promise<string>;
}

/** The Open With applications: the desktop app's settings, or the external tools of an embedding host (VS Code). */
export function openWithTools(): OpenWithTool[] {
  const names = hostTools();
  if (names) return names.map((name, index) => ({ name, run: (left, right, files) => runHostTool({ index, name, left, right, files: [...files] }) }));
  return settings.openWith.map((app) => ({
    name: app.name,
    async run(left, right, files) {
      const words = toolWords(app.command, left, right, files);
      if (!words.length) return "";
      await api.spawnCommand(words[0], words.slice(1));
      return words.join(" ");
    },
  }));
}

/** The program and arguments of an Open With command: `%1`/`%2` are the left/right file, `%F` every file. */
export const toolWords = (command: string, left: string, right: string, files: readonly string[]): string[] =>
  shellWords(command).flatMap((w) => (w === "%F" ? [...files] : [w.replaceAll("%1", left).replaceAll("%2", right).replaceAll("%F", files.join(" "))]));

/** Splits a command line into words; double or single quotes group words. */
export function shellWords(cmd: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cmd))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
