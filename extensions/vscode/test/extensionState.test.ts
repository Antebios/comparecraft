import assert from "node:assert/strict";
import { test } from "node:test";
import { ExtensionState, type StateStore } from "../src/extensionState";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** VS Code's memento as an extension host sees it: `update` sets the value at once and stores the whole state a moment later. */
class Memento implements StateStore {
  value: Record<string, unknown> = {};
  stored: Record<string, unknown> = {};
  /** Runs before the next store, as an echo that arrives between an update and its storing. */
  beforeStore: (() => void) | undefined;

  get<T>(key: string): T | undefined {
    return this.value[key] as T | undefined;
  }

  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) delete this.value[key];
    else this.value[key] = copy(value);
    await Promise.resolve();
    const before = this.beforeStore;
    this.beforeStore = undefined;
    before?.();
    this.stored = copy(this.value);
  }

  /** VS Code's echo of an earlier write: the whole state goes back to that copy. */
  goBack(state: Record<string, unknown>): void {
    this.value = copy(state);
  }
}

test("a value written here is read back while VS Code's copy has gone back, and written again by the next update", async () => {
  const memento = new Memento();
  const state = new ExtensionState(memento, () => 0);
  await state.update("settings", { wrap: true });
  const older = copy(memento.value);
  await state.update("sessions", ["named"]);
  memento.goBack(older);
  assert.equal(memento.get("sessions"), undefined);
  assert.deepEqual(state.get("sessions"), ["named"]);
  assert.deepEqual(state.get("missing", []), []);
  await state.update("tools", ["git"]);
  assert.deepEqual(memento.stored, { settings: { wrap: true }, sessions: ["named"], tools: ["git"] });

  // The echo can also arrive between an update and its storing: the value is written again.
  const before = copy(memento.value);
  memento.beforeStore = () => memento.goBack(before);
  await state.update("tools", ["git", "meld"]);
  assert.deepEqual(memento.stored.tools, ["git", "meld"]);
});

test("another window's value is taken as it is, records end after the hold, and failed writes aren't read back", async () => {
  let now = 0;
  const memento = new Memento();
  const state = new ExtensionState(memento, () => now, 1000);
  await state.update("sessions", ["mine"]);
  memento.goBack({ sessions: ["another window's"] });
  assert.deepEqual(state.get("sessions"), ["another window's"]);
  await state.update("other", 1);
  assert.deepEqual(memento.stored.sessions, ["another window's"]);

  await state.update("wrap", true);
  const written = copy(memento.value);
  memento.goBack({ ...written, wrap: false });
  assert.equal(state.get("wrap"), false, "a value this host never wrote");
  await state.update("wrap", true);
  memento.goBack({ ...written, wrap: false });
  assert.equal(state.get("wrap"), true, "VS Code's copy went back to the value this write replaced");
  now = 2000;
  assert.equal(state.get("wrap"), false, "after the hold, VS Code's copy is read as it is");

  memento.update = () => Promise.reject(new Error("disk full"));
  await assert.rejects(state.update("other", 2), /disk full/);
  assert.equal(state.get("other"), 1);
});
