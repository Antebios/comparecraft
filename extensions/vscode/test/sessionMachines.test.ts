import assert from "node:assert/strict";
import { test } from "node:test";
import type { EmbeddedSessionRecord } from "../src/embeddedCore";
import { listForMachine, machineLabel, sameMachine, upsertForMachine, type SessionMachine } from "../src/sessionMachines";

const local: SessionMachine = { host: "laptop" };
const ssh: SessionMachine = { remote: "ssh-remote", authority: "ssh-remote+build-box", host: "build-box" };
const hex = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("hex");

test("sessions belong to the machine whose paths they name", () => {
  // This computer's windows share their sessions; remotes are told apart by authority, else by host.
  assert.equal(sameMachine({ host: "laptop" }, { host: "renamed" }), true);
  assert.equal(sameMachine(local, ssh), false);
  assert.equal(sameMachine(ssh, { ...ssh, host: "other name" }), true);
  assert.equal(sameMachine(ssh, { ...ssh, authority: "ssh-remote+db-box" }), false);
  assert.equal(sameMachine({ remote: "wsl", host: "pc" }, { remote: "wsl", authority: "wsl+Ubuntu", host: "pc" }), true);
  // Sessions saved before machines were recorded belong to every machine.
  assert.equal(sameMachine(undefined, ssh), true);

  assert.equal(machineLabel(ssh), "SSH: build-box");
  assert.equal(machineLabel({ remote: "ssh-remote", authority: `ssh-remote+${hex({ hostName: "10.0.0.5", user: "me" })}` }), "SSH: 10.0.0.5");
  assert.equal(machineLabel({ remote: "dev-container", authority: `dev-container+${hex({ hostPath: "/home/me/api" })}`, host: "3f2a1c" }), "Dev Container: api");
  assert.equal(machineLabel({ remote: "wsl", authority: "wsl+Ubuntu-24.04" }), "WSL: Ubuntu-24.04");
  assert.equal(machineLabel(local), "Local: laptop");
  assert.equal(machineLabel({ remote: "exotic" }), "exotic");
});

test("names are unique per machine and lists label other machines' sessions", () => {
  const session = (id: string, name: string, machine?: SessionMachine, modified = 1): EmbeddedSessionRecord =>
    ({ id, name, kind: "folder", paths: ["/a", "/b"], options: {}, modified, saved: true, ...(machine ? { machine } : {}) });
  let ids = 0;
  const newId = () => `new-${++ids}`;
  let stored = [session("remote", "Project", ssh), session("old", "Legacy")];
  // The same name on this computer is a session of its own, not a replacement of the SSH host's.
  stored = upsertForMachine(stored, { ...session("here", "project"), modified: 2 }, local, newId);
  assert.deepEqual(stored.map(record => [record.id, record.machine]), [["here", local], ["old", undefined], ["remote", ssh]]);
  // A session of unknown machine is this machine's: saving its name replaces it and records the machine.
  stored = upsertForMachine(stored, { ...session("other", "Legacy"), modified: 3, savedOn: "ignored" }, local, newId);
  assert.deepEqual(stored.map(record => [record.id, record.name]), [["old", "Legacy"], ["here", "project"], ["remote", "Project"]]);
  assert.equal("savedOn" in stored[0]!, false);
  // Another machine's session opened and saved here is copied, never moved.
  stored = upsertForMachine(stored, { ...session("remote", "Copy of remote"), modified: 4 }, local, newId);
  assert.deepEqual(stored.map(record => record.id), ["new-1", "old", "here", "remote"]);

  const listed = listForMachine(stored, local);
  assert.deepEqual(listed.map(record => [record.id, record.savedOn]), [["new-1", undefined], ["old", undefined], ["here", undefined], ["remote", "SSH: build-box"]]);
  assert.equal(listed.some(record => "machine" in record), false);
  assert.deepEqual(listForMachine(stored, ssh).map(record => [record.id, record.savedOn]),
    [["remote", undefined], ["new-1", "Local: laptop"], ["old", "Local: laptop"], ["here", "Local: laptop"]]);
});
