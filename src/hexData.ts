// Byte helpers for Hex Compare: search patterns, chunked search, splicing and endian value decoding.

export type SearchMode = "hex" | "text";

/** Largest search pattern, in bytes. */
export const MAX_PATTERN = 4096;
/** Most bytes one `read_bytes` call returns (4 MB). */
const READ_CAP = 4194304;
/** Bytes searched per read; a match may run up to MAX_PATTERN - 1 bytes past it. */
const CHUNK = READ_CAP - MAX_PATTERN;
const HEX_RADIX = 16;
const HEX_DIGITS_PER_BYTE = 2;
const ASCII_UPPER_A = 0x41;
const ASCII_UPPER_Z = 0x5a;
const ASCII_CASE_OFFSET = 0x20;

// Matches the "0x" prefix of a hex byte, any case.
// Matches: "0xDE" → "DE", "0Xad" → "ad". Rejects: "DE", "x0".
// Try it: https://regex101.com/?regex=0x&flags=gi&testString=0xDE%200Xad%20DE%20x0
const HEX_PREFIX = /0x/gi;
// Matches one separator allowed between hex bytes: whitespace, comma, semicolon, colon or dash.
// Matches: " " and "," in "DE AD,BE". Rejects: "D", "_".
// Try it: https://regex101.com/?regex=%5B%5Cs%2C%3B%3A-%5D&flags=g&testString=DE%20AD%2CBE%3BEF%3A00-11_D
const HEX_SEPARATOR = /[\s,;:-]/g;
// Matches any character that is not a hex digit.
// Matches: "z" in "zz", "g". Rejects: "de", "09AF".
// Try it: https://regex101.com/?regex=%5B%5E0-9a-f%5D&flags=i&testString=zz%0Ade%0A09AF%0Ag
const NOT_HEX_DIGIT = /[^0-9a-f]/i;
// Matches each pair of characters, so "DEAD" splits into "DE" and "AD".
// Matches: "DE", "AD" in "DEAD". Rejects: nothing in "D" (a single character).
// Try it: https://regex101.com/?regex=..&flags=g&testString=DEAD%0AD
const BYTE_PAIR = /../g;

/** Parses hex bytes such as "DE AD BE EF", "deadbeef" or "0xDE,0xAD"; null for anything else. */
export function parseHex(s: string): Uint8Array | null {
  const digits = s.replace(HEX_PREFIX, "").replace(HEX_SEPARATOR, "");
  if (!digits || digits.length % HEX_DIGITS_PER_BYTE || NOT_HEX_DIGIT.test(digits)) return null;
  return Uint8Array.from(digits.match(BYTE_PAIR) ?? [], (pair) => parseInt(pair, HEX_RADIX));
}

/** Search or replacement bytes for the typed text: hex digits, or the text as UTF-8. */
export function patternOf(q: string, mode: SearchMode): Uint8Array | null {
  if (mode === "hex") return parseHex(q);
  return q ? new TextEncoder().encode(q) : null;
}

export const formatHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(HEX_RADIX).padStart(HEX_DIGITS_PER_BYTE, "0").toUpperCase()).join(" ");

const fold = (b: number, ci: boolean) => (ci && b >= ASCII_UPPER_A && b <= ASCII_UPPER_Z ? b + ASCII_CASE_OFFSET : b);

const matchAt = (hay: Uint8Array, needle: Uint8Array, at: number, ci: boolean) =>
  needle.every((b, j) => fold(hay[at + j], ci) === fold(b, ci));

/** First match starting at or after `from`, or -1. `ci` ignores ASCII letter case. */
export function indexOfBytes(hay: Uint8Array, needle: Uint8Array, from = 0, ci = false): number {
  const start = Math.max(0, from);
  const last = hay.length - needle.length;
  if (last < start) return -1;
  const k = hay.subarray(start, last + 1).findIndex((_, j) => matchAt(hay, needle, start + j, ci));
  return k < 0 ? -1 : start + k;
}

/** Last match starting at or before `from`, or -1. */
export function lastIndexOfBytes(hay: Uint8Array, needle: Uint8Array, from = hay.length, ci = false): number {
  const last = Math.min(from, hay.length - needle.length);
  if (last < 0) return -1;
  const k = hay.subarray(0, last + 1).findIndex((_, j) => matchAt(hay, needle, last - j, ci));
  return k < 0 ? -1 : last - k;
}

type Reader = (offset: number, len: number) => Promise<Uint8Array>;

async function searchForward(read: Reader, size: number, needle: Uint8Array, pos: number, ci: boolean): Promise<number> {
  if (pos + needle.length > size) return -1;
  const i = indexOfBytes(await read(pos, Math.min(CHUNK + needle.length - 1, size - pos)), needle, 0, ci);
  return i < 0 ? searchForward(read, size, needle, pos + CHUNK, ci) : pos + i;
}

async function searchBackward(read: Reader, needle: Uint8Array, end: number, ci: boolean): Promise<number> {
  if (end < needle.length) return -1;
  const start = Math.max(0, end - CHUNK - needle.length + 1);
  const data = await read(start, end - start);
  const i = lastIndexOfBytes(data, needle, data.length - needle.length, ci);
  if (i >= 0) return start + i;
  return start ? searchBackward(read, needle, start + needle.length - 1, ci) : -1;
}

/**
 * Finds `needle` in a source of `size` bytes read in chunks: the first match at or after `from`
 * (dir 1) or the last one starting at or before `from` (dir -1). Returns -1 when there is none.
 */
export function searchBytes(read: Reader, size: number, needle: Uint8Array, from: number, dir: 1 | -1, ci: boolean): Promise<number> {
  if (!needle.length || needle.length > size) return Promise.resolve(-1);
  return dir > 0 ? searchForward(read, size, needle, Math.max(0, from), ci) : searchBackward(read, needle, Math.min(size, from + needle.length), ci);
}

/** Removes `del` bytes at `at` and inserts `ins` there, returning a new array. */
export function spliceBytes(a: Uint8Array, at: number, del: number, ins: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length - del + ins.length);
  out.set(a.subarray(0, at));
  out.set(ins, at);
  out.set(a.subarray(at + del), at + ins.length);
  return out;
}

/** Joins byte arrays into one. */
function concatBytes(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((o, p) => (out.set(p, o), o + p.length), 0);
  return out;
}

/** Replaces every non-overlapping match; returns the new bytes and the number of replacements. */
export function replaceAllBytes(a: Uint8Array, needle: Uint8Array, rep: Uint8Array, ci: boolean): [Uint8Array, number] {
  const starts: number[] = [];
  let next = 0;
  a.forEach((_, i) => {
    if (i >= next && i + needle.length <= a.length && matchAt(a, needle, i, ci)) {
      starts.push(i);
      next = i + needle.length;
    }
  });
  if (!starts.length) return [a, 0];
  const parts = starts.flatMap((s, k) => [a.subarray(k ? starts[k - 1] + needle.length : 0, s), rep]);
  return [concatBytes([...parts, a.subarray(starts[starts.length - 1] + needle.length)]), starts.length];
}

export const VALUE_TYPES = ["Int8", "UInt8", "Int16", "UInt16", "Int32", "UInt32", "Int64", "UInt64", "Float32", "Float64"] as const;
export type ValueType = (typeof VALUE_TYPES)[number];

const BYTE = 1;
const WORD = 2;
const DWORD = 4;
const QWORD = 8;
const FLOAT32_DIGITS = 7;
const FLOAT64_DIGITS = 15;

/** How each value type reads from the start of a view, and how many bytes it needs. */
const READERS: Record<ValueType, { width: number; read: (v: DataView, little: boolean) => number | bigint; digits?: number }> = {
  Int8: { width: BYTE, read: (v) => v.getInt8(0) },
  UInt8: { width: BYTE, read: (v) => v.getUint8(0) },
  Int16: { width: WORD, read: (v, le) => v.getInt16(0, le) },
  UInt16: { width: WORD, read: (v, le) => v.getUint16(0, le) },
  Int32: { width: DWORD, read: (v, le) => v.getInt32(0, le) },
  UInt32: { width: DWORD, read: (v, le) => v.getUint32(0, le) },
  Int64: { width: QWORD, read: (v, le) => v.getBigInt64(0, le) },
  UInt64: { width: QWORD, read: (v, le) => v.getBigUint64(0, le) },
  Float32: { width: DWORD, read: (v, le) => v.getFloat32(0, le), digits: FLOAT32_DIGITS },
  Float64: { width: QWORD, read: (v, le) => v.getFloat64(0, le), digits: FLOAT64_DIGITS },
};

/** The values starting at a byte; `byte(i)` is the i-th byte from there, undefined past the end. */
export function decodeValues(byte: (i: number) => number | undefined, little: boolean): Record<ValueType, string> {
  const wanted = Array.from({ length: QWORD }, (_, i) => byte(i));
  const end = wanted.findIndex((b) => b === undefined);
  const bytes = (end < 0 ? wanted : wanted.slice(0, end)) as number[];
  const view = new DataView(new Uint8Array(QWORD).buffer);
  bytes.forEach((b, i) => view.setUint8(i, b));
  const show = (t: ValueType) => {
    const r = READERS[t];
    if (bytes.length < r.width) return "—";
    const x = r.read(view, little);
    return r.digits && typeof x === "number" ? String(Number(x.toPrecision(r.digits))) : String(x);
  };
  return Object.fromEntries(VALUE_TYPES.map((t) => [t, show(t)])) as Record<ValueType, string>;
}
