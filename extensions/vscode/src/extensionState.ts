/**
 * The extension's global state, read back as this extension host wrote it.
 *
 * VS Code's main process echoes each write of an extension's state to every window about 200 ms later, and a window
 * takes the echo even over a newer value it hasn't stored yet. So after two updates 100-200 ms apart,
 * `globalState.get` returns the older copy for a moment, and an update made in that moment stores the older copy for
 * good (seen in every try with VS Code 1.148). Here, a value this extension host wrote is read back while VS Code's
 * copy shows one of the values it replaced, and is written again by the next update, or by its own update if the
 * copy went back before VS Code stored it. A value this host didn't write, such as another window's, is taken as it is.
 * Browser-safe: no Node or VS Code imports.
 */

/** The part of `vscode.Memento` used here. */
export interface StateStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void>;
}

interface Written {
  /** The value written, as JSON; undefined when it was removed. */
  readonly json: string | undefined;
  /** The values it replaced, as JSON: VS Code's copy showing one of them has gone back to older state. */
  readonly replaced: ReadonlySet<string | undefined>;
  /** Until when VS Code's copy may still go back; Infinity until the write is stored. */
  until: number;
}

const toJson = (value: unknown): string | undefined => (value === undefined ? undefined : JSON.stringify(value));
const fromJson = (json: string | undefined): unknown => (json === undefined ? undefined : JSON.parse(json));

export class ExtensionState {
  private readonly written = new Map<string, Written>();
  private writes: Promise<unknown> = Promise.resolve();

  /** `hold`: how long after a write VS Code's copy may still go back (its echo arrives in about 200 ms). */
  constructor(private readonly store: StateStore, private readonly now: () => number = Date.now, private readonly hold = 3000) {}

  get<T>(key: string): T | undefined;
  get<T>(key: string, fallback: T): T;
  get<T>(key: string, fallback?: T): T | undefined {
    const entry = this.entry(key);
    const value = (entry && this.reverted(key, entry) ? fromJson(entry.json) : this.store.get<unknown>(key)) as T | undefined;
    return value === undefined ? fallback : value;
  }

  /** Writes `value` (undefined removes the key); writes run one at a time. */
  update(key: string, value: unknown): Promise<void> {
    const previous = this.entry(key);
    const json = toJson(value);
    const replaced = new Set(previous ? [...previous.replaced, previous.json] : []);
    replaced.add(toJson(this.store.get<unknown>(key)));
    replaced.delete(json);
    const entry: Written = { json, replaced, until: Infinity };
    this.written.set(key, entry);
    const write = this.writes.then(() => this.write(key, entry));
    this.writes = write.catch(() => undefined);
    return write;
  }

  private async write(key: string, entry: Written): Promise<void> {
    try {
      // A later update of the key writes the newer value instead.
      for (let attempt = 0; attempt < 3 && this.written.get(key) === entry; attempt++) {
        // One update stores this value and any other written here that VS Code's copy has gone back on.
        const keys = [...this.written].filter(([other, item]) => other === key || this.reverted(other, item)).map(([other]) => other);
        await Promise.all(keys.map(other => this.store.update(other, fromJson(this.written.get(other)?.json))));
        if (!this.reverted(key, entry)) break;
      }
      entry.until = this.now() + this.hold;
    } catch (error) {
      if (this.written.get(key) === entry) this.written.delete(key);
      throw error;
    }
  }

  /** The record of the latest write of `key` while VS Code's copy may still go back. */
  private entry(key: string): Written | undefined {
    const entry = this.written.get(key);
    if (entry && entry.until <= this.now()) this.written.delete(key);
    return this.written.get(key);
  }

  /** Whether VS Code's copy shows a value the write replaced; another value (another window's) ends the record. */
  private reverted(key: string, entry: Written): boolean {
    const shown = toJson(this.store.get<unknown>(key));
    if (shown === entry.json) return false;
    if (entry.replaced.has(shown)) return true;
    if (entry.until !== Infinity && this.written.get(key) === entry) this.written.delete(key);
    return false;
  }
}
