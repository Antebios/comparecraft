export type RowKind = "same" | "unimportant" | "changed" | "left" | "right";
export interface Row {
  l?: number;
  r?: number;
  k: RowKind;
  h?: number;
  ls?: [number, number][];
  rs?: [number, number][];
}
export interface Hunk {
  start: number;
  end: number;
  important: boolean;
  /** Marked "Ignored" by the user (frontend only); treated as unimportant. */
  ignored?: boolean;
}
export interface DiffResult {
  rows: Row[];
  hunks: Hunk[];
  important: number;
  unimportant: number;
  sameLines: number;
  identical: boolean;
}

export interface TextSide {
  label: string;
  lines: readonly string[];
  description?: string;
}

export interface TextViewport {
  difference: number;
  top: number;
  left: number;
  right: number;
}

export interface ViewportProps {
  initialViewport?: TextViewport;
  onReady?: (capture: () => TextViewport) => void;
}

export interface TextComparisonProps extends ViewportProps {
  left: TextSide;
  right: TextSide;
  diff: DiffResult;
}

export type HexAlign = "none" | "fast" | "complete";

/** Aligned byte map. Kinds: 0 same, 1 left only, 2 right only, 3 different. */
export interface HexAlignment {
  leftSize: number;
  rightSize: number;
  align: HexAlign;
  map: [number, number][];
  counts: [number, number, number, number];
}

export interface HexComparisonProps extends ViewportProps {
  left: { label: string; bytes: Uint8Array };
  right: { label: string; bytes: Uint8Array };
  alignment: HexAlignment;
}

export interface TableRow {
  l?: number;
  r?: number;
  k: RowKind;
  /** Columns that differ. */
  cells?: number[];
  /** Subset of `cells` whose differences are unimportant. */
  minor?: number[];
}

export interface TableResult {
  header: string[];
  left: string[][];
  right: string[][];
  rows: TableRow[];
  delimiter: string;
  columns: number;
}

export interface TableComparisonProps extends ViewportProps {
  data: TableResult;
  leftLabel: string;
  rightLabel: string;
  rightHeader: string[];
  rightDelimiter: string;
  keys: readonly number[];
  onKeysChange: (keys: number[]) => void;
}

export interface PicInfo {
  width: number;
  height: number;
  format: string;
  hasAlpha: boolean;
}

export interface PixResult {
  left: PicInfo;
  right: PicInfo;
  width: number;
  height: number;
  counts: { same: number; unimportant: number; important: number; leftOrphan: number; rightOrphan: number };
  /** PNG data URL of the rendered difference picture. */
  image: string;
  /** Transformed pictures (rotated/flipped/scaled), null when shown as loaded. */
  sides: [string | null, string | null];
}
