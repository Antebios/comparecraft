/**
 * Saved sessions remember the machine they were saved on. VS Code keeps the extension's global state on the
 * computer running the window, shared by its local and remote windows (SSH hosts, WSL, containers), whose paths
 * differ. Pure: shared by the Node and browser extension hosts and the unit tests.
 */
import { upsertEmbeddedSession, type EmbeddedSessionRecord } from "./embeddedCore";

/** Where the extension ran when a session was saved. */
export interface SessionMachine {
  /** `vscode.env.remoteName`; absent in this computer's own windows. */
  readonly remote?: string;
  /** Authority of the remote window's workspace folders (for example "ssh-remote+build-box"). */
  readonly authority?: string;
  /** Host name of the computer the extension ran on. */
  readonly host?: string;
}

const KINDS: Record<string, string> = {
  "ssh-remote": "SSH", "wsl": "WSL", "dev-container": "Dev Container", "attached-container": "Container", "codespaces": "Codespace", "tunnel": "Tunnel"
};

/** The machine of a stored session; undefined for sessions saved before machines were recorded. */
export function readMachine(value: unknown): SessionMachine | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const field = (key: keyof SessionMachine) => (typeof v[key] === "string" && v[key] !== "" ? { [key]: v[key] as string } : {});
  return { ...field("remote"), ...field("authority"), ...field("host") };
}

/**
 * Whether a session saved on `saved` belongs to `current`: this computer's windows share their sessions; a remote
 * is the same remote authority, else the same kind of remote on the same host. A session of unknown machine
 * belongs to every machine.
 */
export function sameMachine(saved: SessionMachine | undefined, current: SessionMachine): boolean {
  if (!saved) return true;
  if ((saved.remote ?? "") !== (current.remote ?? "")) return false;
  if (!current.remote) return true;
  if (saved.authority && current.authority) return saved.authority === current.authority;
  return (saved.host ?? "") === (current.host ?? "");
}

/** The name of a session's machine in lists: "SSH: build-box", "WSL: Ubuntu", "Local: laptop". */
export function machineLabel(machine: SessionMachine): string {
  if (!machine.remote) return machine.host ? `Local: ${machine.host}` : "Local";
  const kind = KINDS[machine.remote] ?? machine.remote;
  const name = authorityName(machine.authority) ?? machine.host;
  return name ? `${kind}: ${name}` : kind;
}

/** The readable part of a remote authority; some (containers, some SSH hosts) are hex-encoded JSON. */
function authorityName(authority: string | undefined): string | undefined {
  const plus = authority?.indexOf("+") ?? -1;
  const part = plus >= 0 ? authority!.slice(plus + 1) : "";
  if (!part) return undefined;
  if (/^(?:[0-9a-f]{2}){8,}$/i.test(part)) {
    try {
      const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(part.match(/../g)!, byte => parseInt(byte, 16)))) as Record<string, unknown>;
      if (typeof json.hostName === "string") return json.hostName;
      // Dev containers: the folder the container was opened from.
      if (typeof json.hostPath === "string") return json.hostPath.split(/[\\/]/).filter(Boolean).pop();
      return undefined;
    } catch {
      return undefined;
    }
  }
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** A stored session as lists show it: without its machine, and labeled `savedOn` when another machine saved it. */
export type ListedSession<T> = Omit<T, "machine"> & { savedOn?: string };

/** `stored` as `current` lists them: its own sessions first, then other machines' sessions with their machine. */
export function listForMachine<T extends { machine?: unknown }>(stored: readonly T[], current: SessionMachine): ListedSession<T>[] {
  const listed = stored.map(record => {
    const { machine, ...rest } = record;
    const saved = readMachine(machine);
    return sameMachine(saved, current) ? { mine: true, session: rest } : { mine: false, session: { ...rest, savedOn: machineLabel(saved!) } };
  });
  return [...listed.filter(item => item.mine), ...listed.filter(item => !item.mine)].map(item => item.session);
}

/**
 * Saves `input` as `current`'s session. Names are unique per machine, so other machines' sessions are never
 * replaced: a session opened from another machine and saved here becomes a copy with `newId`.
 */
export function upsertForMachine(stored: readonly EmbeddedSessionRecord[], input: Record<string, unknown>, current: SessionMachine, newId: () => string): EmbeddedSessionRecord[] {
  const { savedOn: _savedOn, machine: _machine, ...session } = input;
  const mine = stored.filter(record => sameMachine(readMachine(record.machine), current));
  const others = stored.filter(record => !sameMachine(readMachine(record.machine), current));
  const copied = others.some(record => record.id === session.id) && !mine.some(record => record.id === session.id);
  const next = [...upsertEmbeddedSession(mine, { ...session, ...(copied ? { id: newId() } : {}), machine: current }), ...others];
  return next.sort((a, b) => b.modified - a.modified);
}
