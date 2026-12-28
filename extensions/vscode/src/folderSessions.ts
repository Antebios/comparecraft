import { isFolderKind, parseSpec, requireObject, requireString, type EmbeddedSpec, type FolderKind } from "./embeddedCore";
import { readMachine, type SessionMachine } from "./sessionMachines";

export const FOLDER_SESSIONS_KEY = "comparecraft.folderSessions";

export interface FolderSession {
  id: string;
  name: string;
  /** Sessions of Folder Sync panels open the sync dialog. */
  kind: FolderKind;
  paths: string[];
  options: Record<string, unknown>;
  modified: number;
  saved: boolean;
  locked?: boolean;
  /** Where it was saved (see sessionMachines.ts). */
  machine?: SessionMachine;
}

export function parseFolderSession(value: unknown): FolderSession {
  const v = requireObject(value, "folder session");
  if (!isFolderKind(v.kind)) throw new Error("Only folder sessions can be stored here.");
  const id = requireString(v.id, "session ID"), name = requireString(v.name, "session name");
  if (!id || (v.saved === true && !name.trim())) throw new Error("A saved folder session needs an identity and name.");
  if (typeof v.modified !== "number" || !Number.isFinite(v.modified) || typeof v.saved !== "boolean") throw new Error("Invalid session metadata.");
  if (v.locked !== undefined && typeof v.locked !== "boolean") throw new Error("Invalid session lock.");
  const spec = parseSpec({ kind: v.kind, paths: v.paths, options: v.options });
  const machine = readMachine(v.machine);
  return { id, name, kind: v.kind, paths: spec.paths, options: spec.options, modified: v.modified, saved: v.saved,
    ...(typeof v.locked === "boolean" ? { locked: v.locked } : {}), ...(machine ? { machine } : {}) };
}

export function sessionSpec(session: FolderSession): EmbeddedSpec {
  return parseSpec({ kind: session.kind, paths: session.paths, options: session.options,
    sessionId: session.id, sessionName: session.saved ? session.name : undefined, locked: session.locked });
}
