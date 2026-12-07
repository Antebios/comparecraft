import type { JSX } from "solid-js";

/*
 * CompareCraft's own icon set: small 24×24 SVG drawings for toolbars, the Home screen and file lists.
 * Shapes use fixed fills that read on both themes; outlines that should follow the text colour use
 * currentColor. Icons are decorative (aria-hidden): the button or label next to them carries the name.
 */

const C = {
  folder: "#f2b84b",
  folderEdge: "#b88326",
  folderBack: "#d99a2b",
  paper: "#f5f7fb",
  paperEdge: "#8c95a8",
  ink: "#9aa3b5",
  blue: "#4a86f0",
  red: "#e5484d",
  green: "#3aa55d",
  purple: "#9b6ce0",
  orange: "#f08a24",
  teal: "#22a3a3",
};

/** Line weights, in 24×24 icon units. */
const W = { hair: 1.2, thin: 1.6, mid: 1.9, bold: 2.2, heavy: 2.5 } as const;

/** Vertical centre of the 24×24 grid. */
const MID_Y = 12;

/** Toolbar icon size in CSS pixels; Home draws them larger. */
const DEFAULT_ICON_SIZE = 20;

/* ---------- building blocks (all in 24×24 space) ---------- */

/** A folder; `dx`/`dy`/`s` place and scale it. */
const Folder = (p: { dx?: number; dy?: number; s?: number; fill?: string }) => (
  <g transform={`translate(${p.dx ?? 0} ${p.dy ?? 0}) scale(${p.s ?? 1})`}>
    <path d="M2 6.5a1.5 1.5 0 0 1 1.5-1.5h5l2 2h10a1.5 1.5 0 0 1 1.5 1.5V9H2z" fill={C.folderBack} stroke={C.folderEdge} stroke-width="1" stroke-linejoin="round" />
    <path d="M2 9h20v9.5a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 2 18.5z" fill={p.fill ?? C.folder} stroke={C.folderEdge} stroke-width="1" stroke-linejoin="round" />
  </g>
);

/** A sheet of paper with text lines; `lines` false leaves it blank. */
const Page = (p: { dx?: number; dy?: number; s?: number; lines?: boolean; tint?: string }) => (
  <g transform={`translate(${p.dx ?? 0} ${p.dy ?? 0}) scale(${p.s ?? 1})`}>
    <path d="M5 2.5h9.5L19 7v14a.5.5 0 0 1-.5.5h-13A.5.5 0 0 1 5 21z" fill={C.paper} stroke={C.paperEdge} stroke-width="1" stroke-linejoin="round" />
    <path d="M14.5 2.5V7H19" fill="none" stroke={C.paperEdge} stroke-width="1" stroke-linejoin="round" />
    {p.lines !== false && (
      <g stroke={p.tint ?? C.ink} stroke-width="1.2" stroke-linecap="round">
        <path d="M8 10.5h8M8 13.5h8M8 16.5h5.5" />
      </g>
    )}
  </g>
);

const stroke = (color: string, w: number = W.bold) => ({ fill: "none", stroke: color, "stroke-width": w, "stroke-linecap": "round" as const, "stroke-linejoin": "round" as const });

const ArrowLeft = (p: { color?: string; y?: number }) => <path d={`M19 ${p.y ?? MID_Y}H6m5-5-5 5 5 5`} {...stroke(p.color ?? C.blue, W.heavy)} />;
const ArrowRight = (p: { color?: string; y?: number }) => <path d={`M5 ${p.y ?? MID_Y}h13m-5-5 5 5-5 5`} {...stroke(p.color ?? C.blue, W.heavy)} />;
const Triangle = (p: { up?: boolean; color?: string }) =>
  p.up ? <path d="M12 6 19 17H5z" fill={p.color ?? C.blue} /> : <path d="M12 18 5 7h14z" fill={p.color ?? C.blue} />;

/* ---------- toolbar icons ---------- */

const ICONS = {
  home: () => (
    <>
      <path d="M3.5 11.5 12 4l8.5 7.5" {...stroke(C.orange, W.bold)} />
      <path d="M6 10.5V20h12v-9.5" fill={C.folder} stroke={C.folderEdge} stroke-width="1" stroke-linejoin="round" />
      <rect x="10" y="14" width="4" height="6" fill={C.folderEdge} />
    </>
  ),
  sessions: () => (
    <>
      <rect x="3" y="8" width="18" height="12" rx="1.5" fill={C.folder} stroke={C.folderEdge} />
      <path d="M9 8V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" {...stroke(C.folderEdge, W.thin)} />
      <path d="M3 13h18" stroke={C.folderEdge} />
      <rect x="10.5" y="11.5" width="3" height="3" rx=".5" fill={C.folderEdge} />
    </>
  ),
  all: () => <path d="M12 4v16M5 8l14 8M19 8 5 16" {...stroke("currentColor", W.bold)} />,
  diffs: () => (
    <>
      <path d="M5 9h14M5 15h14" {...stroke(C.red, W.heavy)} />
      <path d="M15 5 9 19" {...stroke(C.red, W.heavy)} />
    </>
  ),
  same: () => <path d="M5 9h14M5 15h14" {...stroke(C.green, W.heavy)} />,
  minor: () => <path d="M4.5 9.5c2.5-2.5 5-2.5 7.5 0s5 2.5 7.5 0M4.5 15.5c2.5-2.5 5-2.5 7.5 0s5 2.5 7.5 0" {...stroke(C.blue, W.bold)} />,
  orphans: () => (
    <>
      <Page s={0.8} dx={1} dy={2.4} lines={false} />
      <path d="M15.5 9.5h5M18 7v5" {...stroke(C.purple, W.bold)} />
    </>
  ),
  noOrphans: () => (
    <>
      <Page s={0.8} dx={1} dy={2.4} lines={false} />
      <path d="M15.5 9.5h5" {...stroke(C.purple, W.bold)} />
    </>
  ),
  moved: () => (
    <>
      <Page s={0.7} dx={-1} dy={4} lines={false} />
      <path d="M12 12h8m-3-3 3 3-3 3" {...stroke(C.purple, W.bold)} />
    </>
  ),
  changes: () => (
    <>
      <Page s={0.9} dx={1.2} dy={1.2} lines={false} />
      <path d="M8.5 14.5h7M10.5 18l3-7" {...stroke(C.red, W.mid)} />
    </>
  ),
  conflicts: () => (
    <>
      <path d="M12 3.5 21.5 20h-19z" fill={C.orange} stroke="#b8650f" stroke-linejoin="round" />
      <path d="M12 9.5v5" {...stroke("#fff", W.bold)} />
      <circle cx="12" cy="17.3" r="1.2" fill="#fff" />
    </>
  ),
  rules: () => (
    <>
      <path d="M12 4v16M7 20h10M5 7h14" {...stroke("currentColor", W.mid)} />
      <path d="M5 7 2.5 13a2.5 2.5 0 0 0 5 0zM19 7l-2.5 6a2.5 2.5 0 0 0 5 0z" fill={C.blue} stroke={C.blue} stroke-width="1" stroke-linejoin="round" />
    </>
  ),
  filters: () => <path d="M3.5 5h17l-6.5 7.5V19l-4 2v-8.5z" fill={C.blue} stroke="#2f62c4" stroke-linejoin="round" />,
  peek: () => (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" fill={C.paper} stroke={C.paperEdge} stroke-linejoin="round" />
      <circle cx="12" cy="12" r="3.6" fill={C.blue} />
      <circle cx="12" cy="12" r="1.5" fill="#1d2330" />
    </>
  ),
  gitignore: () => (
    <>
      <circle cx="7" cy="6" r="2.2" fill={C.orange} />
      <circle cx="7" cy="18" r="2.2" fill={C.orange} />
      <circle cx="17" cy="9" r="2.2" fill={C.orange} />
      <path d="M7 8.2v7.6M17 11.2c0 3.5-10 1.5-10 4.6" {...stroke(C.orange, W.mid)} />
    </>
  ),
  expand: () => (
    <>
      <path d="M5 4v15M5 7h5M5 13h5M5 19h5" {...stroke("currentColor", W.thin)} />
      <rect x="11" y="4.5" width="9" height="5" rx="1" fill={C.folder} stroke={C.folderEdge} />
      <rect x="11" y="10.5" width="9" height="5" rx="1" fill={C.folder} stroke={C.folderEdge} />
      <path d="M15.5 17v4m-2-2h4" {...stroke(C.green, W.mid)} />
    </>
  ),
  collapse: () => (
    <>
      <path d="M5 4v12M5 7h5M5 13h5" {...stroke("currentColor", W.thin)} />
      <rect x="11" y="4.5" width="9" height="5" rx="1" fill={C.folder} stroke={C.folderEdge} />
      <rect x="11" y="10.5" width="9" height="5" rx="1" fill={C.folder} stroke={C.folderEdge} />
      <path d="M13.5 19h4" {...stroke(C.red, W.mid)} />
    </>
  ),
  copyLeft: () => <ArrowLeft color={C.orange} />,
  copyRight: () => <ArrowRight color={C.orange} />,
  delete: () => (
    <>
      <path d="M4.5 6.5h15" {...stroke("currentColor", W.mid)} />
      <path d="M9.5 6.5V4.5h5v2" {...stroke("currentColor", W.thin)} />
      <path d="M6.5 6.5 7.5 20h9l1-13.5" fill={C.red} stroke="#a8282c" stroke-linejoin="round" />
      <path d="M10 10v7M14 10v7" {...stroke("#fff", W.thin)} />
    </>
  ),
  sync: () => (
    <>
      <path d="M5 9a7 7 0 0 1 12.5-3.5L19 7" {...stroke(C.blue, W.bold)} />
      <path d="M19 3v4h-4" {...stroke(C.blue, W.bold)} />
      <path d="M19 15a7 7 0 0 1-12.5 3.5L5 17" {...stroke(C.green, W.bold)} />
      <path d="M5 21v-4h4" {...stroke(C.green, W.bold)} />
    </>
  ),
  swap: () => (
    <>
      <path d="M4 8.5h14m-4-4 4 4-4 4" {...stroke(C.blue, W.bold)} />
      <path d="M20 15.5H6m4-4-4 4 4 4" {...stroke(C.orange, W.bold)} />
    </>
  ),
  refresh: () => (
    <>
      <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" {...stroke(C.orange, W.heavy)} />
      <path d="M18.5 3v4.5H14" {...stroke(C.orange, W.heavy)} />
    </>
  ),
  save: () => (
    <>
      <path d="M4 5a1 1 0 0 1 1-1h11.5L20 7.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" fill={C.blue} stroke="#2f62c4" stroke-linejoin="round" />
      <rect x="7.5" y="4" width="8" height="5" fill={C.paper} />
      <rect x="12.5" y="5" width="2" height="3" fill="#2f62c4" />
      <rect x="7" y="12.5" width="10" height="7.5" rx=".5" fill={C.paper} />
    </>
  ),
  saveAs: () => (
    <>
      <path d="M4 5a1 1 0 0 1 1-1h11.5L20 7.5V12M4 5v14a1 1 0 0 0 1 1h7" fill={C.blue} stroke="#2f62c4" stroke-linejoin="round" />
      <rect x="7.5" y="4" width="8" height="5" fill={C.paper} />
      <path d="m14 20 1-3.5 5-5 2.5 2.5-5 5z" fill={C.orange} stroke="#b8650f" stroke-linejoin="round" />
    </>
  ),
  undo: () => (
    <>
      <path d="M8 13H15a4.5 4.5 0 0 1 0 9h-3" {...stroke(C.blue, W.bold)} transform="translate(0 -4)" />
      <path d="m8 4.5-4 4.5 4 4.5" {...stroke(C.blue, W.bold)} />
    </>
  ),
  prev: () => <Triangle up />,
  next: () => <Triangle />,
  prevConflict: () => <Triangle up color={C.orange} />,
  nextConflict: () => <Triangle color={C.orange} />,
  lineAdd: () => (
    <>
      <path d="M4 7h16M4 17h16" {...stroke(C.ink, W.thin)} />
      <path d="M12 8.5v7M8.5 12h7" {...stroke(C.green, W.heavy)} />
    </>
  ),
  lineDelete: () => (
    <>
      <path d="M4 7h16M4 17h16" {...stroke(C.ink, W.thin)} />
      <path d="M8 12h8" {...stroke(C.red, W.heavy)} />
    </>
  ),
  wrap: () => (
    <>
      <path d="M4 6h16M4 18h6" {...stroke("currentColor", W.mid)} />
      <path d="M4 12h12.5a3 3 0 0 1 0 6H13" {...stroke(C.blue, W.mid)} />
      <path d="m15 15.5-2.5 2.5 2.5 2.5" {...stroke(C.blue, W.mid)} />
    </>
  ),
  edit: () => (
    <>
      <path d="m4 20 1.2-4.5L16 4.7a1.8 1.8 0 0 1 2.6 0l.7.7a1.8 1.8 0 0 1 0 2.6L8.5 18.8z" fill={C.orange} stroke="#b8650f" stroke-linejoin="round" />
      <path d="m14.5 6.2 3.3 3.3" stroke="#b8650f" />
      <path d="M4 20l1.2-4.5 3.3 3.3z" fill={C.paper} stroke="#b8650f" stroke-linejoin="round" />
    </>
  ),
  unresolve: () => (
    <>
      <circle cx="12" cy="12" r="8.5" fill={C.red} />
      <path d="m8.5 8.5 7 7m0-7-7 7" {...stroke("#fff", W.bold)} />
    </>
  ),
  merge: () => (
    <>
      <path d="M6 4v5c0 3 6 3 6 6v5M18 4v5c0 3-6 3-6 6" {...stroke(C.blue, W.bold)} />
      <path d="m9 17.5 3 3 3-3" {...stroke(C.blue, W.bold)} />
    </>
  ),
  takeLeft: () => (
    <>
      <rect x="3" y="5" width="7" height="14" rx="1" fill={C.blue} />
      <path d="M21 12h-8m3-3-3 3 3 3" {...stroke("currentColor", W.bold)} />
    </>
  ),
  takeRight: () => (
    <>
      <rect x="14" y="5" width="7" height="14" rx="1" fill={C.blue} />
      <path d="M3 12h8m-3-3 3 3-3 3" {...stroke("currentColor", W.bold)} />
    </>
  ),
  takeBase: () => (
    <>
      <rect x="8.5" y="5" width="7" height="14" rx="1" fill={C.teal} />
      <path d="M3 12h3M18 12h3" {...stroke("currentColor", W.bold)} />
    </>
  ),
  leftRight: () => (
    <>
      <rect x="4" y="4" width="16" height="7" rx="1" fill={C.blue} />
      <rect x="4" y="13" width="16" height="7" rx="1" fill={C.orange} />
    </>
  ),
  rightLeft: () => (
    <>
      <rect x="4" y="4" width="16" height="7" rx="1" fill={C.orange} />
      <rect x="4" y="13" width="16" height="7" rx="1" fill={C.blue} />
    </>
  ),
  rotateCw: () => (
    <>
      <path d="M18.5 12A6.5 6.5 0 1 1 12 5.5h3" {...stroke(C.blue, W.bold)} />
      <path d="m13 2.5 3 3-3 3" {...stroke(C.blue, W.bold)} />
    </>
  ),
  rotateCcw: () => (
    <>
      <path d="M5.5 12A6.5 6.5 0 1 0 12 5.5H9" {...stroke(C.blue, W.bold)} />
      <path d="m11 2.5-3 3 3 3" {...stroke(C.blue, W.bold)} />
    </>
  ),
  flipH: () => (
    <>
      <path d="M12 3v18" {...stroke("currentColor", W.thin)} stroke-dasharray="2 2" />
      <path d="M10 6 3 18h7z" fill={C.blue} />
      <path d="M14 6l7 12h-7z" fill="none" stroke={C.blue} stroke-linejoin="round" />
    </>
  ),
  flipV: () => (
    <>
      <path d="M3 12h18" {...stroke("currentColor", W.thin)} stroke-dasharray="2 2" />
      <path d="M6 10 18 3v7z" fill={C.blue} />
      <path d="m6 14 12 7v-7z" fill="none" stroke={C.blue} stroke-linejoin="round" />
    </>
  ),
  autoScale: () => (
    <>
      <rect x="3" y="9" width="8" height="8" rx="1" fill="none" stroke={C.ink} stroke-width="1.6" />
      <rect x="9" y="4" width="12" height="13" rx="1" fill="none" stroke={C.blue} stroke-width="1.8" />
      <path d="M6 20l3-3" {...stroke(C.blue, W.mid)} />
    </>
  ),
  zoomIn: () => (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" fill={C.paper} stroke={C.paperEdge} stroke-width="1.6" />
      <path d="m15.5 15.5 5 5" {...stroke("currentColor", W.heavy)} />
      <path d="M10.5 7.5v6M7.5 10.5h6" {...stroke(C.blue, W.bold)} />
    </>
  ),
  zoomOut: () => (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" fill={C.paper} stroke={C.paperEdge} stroke-width="1.6" />
      <path d="m15.5 15.5 5 5" {...stroke("currentColor", W.heavy)} />
      <path d="M7.5 10.5h6" {...stroke(C.blue, W.bold)} />
    </>
  ),
  actualSize: () => (
    <>
      <rect x="3" y="5" width="18" height="14" rx="1.5" fill="none" stroke={C.paperEdge} stroke-width="1.6" />
      <path d="M7.5 9.5 9 8.5V16M15 9.5l1.5-1V16" {...stroke(C.blue, W.mid)} />
      <circle cx="12" cy="11" r=".9" fill="currentColor" />
      <circle cx="12" cy="14" r=".9" fill="currentColor" />
    </>
  ),
  fit: () => (
    <>
      <rect x="6.5" y="6.5" width="11" height="11" rx="1" fill={C.blue} opacity=".35" />
      <path d="M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5" {...stroke(C.blue, W.bold)} />
    </>
  ),
  clipboard: () => (
    <>
      <rect x="5" y="4.5" width="14" height="17" rx="1.5" fill={C.folder} stroke={C.folderEdge} />
      <rect x="8.5" y="3" width="7" height="3.5" rx="1" fill={C.paperEdge} />
      <rect x="7.5" y="8.5" width="9" height="10.5" fill={C.paper} />
      <path d="M9.5 11.5h5M9.5 14h5M9.5 16.5h3" {...stroke(C.ink, W.hair)} />
    </>
  ),
  desktop: () => (
    <>
      <rect x="2.5" y="4" width="19" height="13" rx="1.5" fill={C.blue} stroke="#2f62c4" />
      <rect x="4.5" y="6" width="15" height="9" fill="#cfe0ff" />
      <path d="M9 20.5h6M12 17v3.5" {...stroke("currentColor", W.mid)} />
    </>
  ),
  tolerance: () => (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" fill={C.paper} stroke={C.paperEdge} />
      <path d="M6 15c2-6 4-6 6 0s4 6 6-2" {...stroke(C.red, W.bold)} />
    </>
  ),
  range: () => (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" fill={C.paper} stroke={C.paperEdge} />
      <rect x="6" y="12" width="3" height="6" fill={C.green} />
      <rect x="10.5" y="8" width="3" height="10" fill={C.orange} />
      <rect x="15" y="5.5" width="3" height="12.5" fill={C.red} />
    </>
  ),
  blend: () => (
    <>
      <circle cx="9" cy="12" r="6" fill={C.blue} opacity=".75" />
      <circle cx="15" cy="12" r="6" fill={C.orange} opacity=".75" />
    </>
  ),
  toggleSide: () => (
    <>
      <rect x="3" y="5" width="8" height="14" rx="1" fill={C.blue} />
      <rect x="13" y="5" width="8" height="14" rx="1" fill="none" stroke={C.blue} stroke-width="1.6" />
      <path d="M8 3.5c2-1.5 6-1.5 8 0m0 0-.5-2m.5 2-2 .3" {...stroke("currentColor", W.thin)} />
    </>
  ),
  structure: () => (
    <>
      <Folder s={0.62} dx={-0.5} dy={-0.6} />
      <Folder s={0.62} dx={8.5} dy={8.4} />
      <path d="M5 12v5.5h4" {...stroke("currentColor", W.thin)} />
    </>
  ),
  /* ---------- items and comparison kinds (also drawn large on Home) ---------- */
  folder: () => <Folder />,
  file: () => <Page lines={false} />,
  session: () => (
    <>
      <Folder s={0.95} dx={0.6} dy={0} />
      <Page s={0.5} dx={6} dy={9} />
      <Page s={0.5} dx={11} dy={10} />
    </>
  ),
  kindFolder: () => (
    <>
      <Folder dx={-1.6} dy={-1.8} s={0.85} fill={C.folderBack} />
      <Folder dx={2.2} dy={2.8} s={0.85} />
    </>
  ),
  kindFolderMerge: () => (
    <>
      <Folder dx={-1.6} dy={-2.6} s={0.7} fill={C.folderBack} />
      <Folder dx={8.3} dy={-2.6} s={0.7} fill={C.folderBack} />
      <Folder dx={3.4} dy={6.4} s={0.75} />
    </>
  ),
  kindFolderSync: () => (
    <>
      <Folder />
      <path d="M8.2 13.2a4 4 0 0 1 7-1.8" {...stroke(C.blue, W.mid)} />
      <path d="M15.8 9.2v2.6h-2.6" {...stroke(C.blue, W.mid)} />
      <path d="M15.8 15.6a4 4 0 0 1-7 1.8" {...stroke(C.purple, W.mid)} />
      <path d="M8.2 19.6V17h2.6" {...stroke(C.purple, W.mid)} />
    </>
  ),
  kindText: () => (
    <>
      <Page dx={-2.2} dy={-0.8} s={0.9} />
      <Page dx={3.2} dy={2} s={0.9} tint={C.red} />
    </>
  ),
  kindTextMerge: () => (
    <>
      <Page dx={-3} dy={-1} s={0.8} tint={C.blue} />
      <Page dx={7} dy={-1} s={0.8} tint={C.orange} />
      <Page dx={2} dy={4.6} s={0.8} tint={C.green} />
    </>
  ),
  kindTextEdit: () => (
    <>
      <Page dx={-2.4} dy={0} s={1} />
      <g transform="translate(7 2) scale(.7)">
        <path d="m4 20 1.2-4.5L16 4.7a1.8 1.8 0 0 1 2.6 0l.7.7a1.8 1.8 0 0 1 0 2.6L8.5 18.8z" fill={C.orange} stroke="#b8650f" stroke-linejoin="round" />
        <path d="M4 20l1.2-4.5 3.3 3.3z" fill={C.paper} stroke="#b8650f" stroke-linejoin="round" />
      </g>
    </>
  ),
  kindHex: () => (
    <>
      <Page lines={false} />
      <text x="12" y="17.2" font-size="6.6" font-family="monospace" font-weight="700" text-anchor="middle" fill={C.blue}>0x</text>
      <path d="M8 10h8" {...stroke(C.ink, W.hair)} />
    </>
  ),
  kindPicture: () => (
    <>
      <rect x="2.5" y="4" width="19" height="16" rx="1.5" fill="#cfe7ff" stroke={C.paperEdge} />
      <circle cx="8" cy="9" r="2" fill={C.orange} />
      <path d="M2.5 18 9 12l4 4 3-3 5.5 5.5V20h-19z" fill={C.green} />
    </>
  ),
  kindTable: () => (
    <>
      <rect x="3" y="4" width="18" height="16" rx="1.5" fill={C.paper} stroke={C.paperEdge} />
      <rect x="3" y="4" width="18" height="4" rx="1.5" fill={C.blue} />
      <path d="M3 12h18M3 16h18M9 8v12M15 8v12" stroke={C.paperEdge} />
      <rect x="9.5" y="12.5" width="5" height="3" fill="#fbd3d4" />
    </>
  ),
  kindPatch: () => (
    <>
      <Page />
      <path d="M8 10.5h3M9.5 9v3" {...stroke(C.green, W.thin)} />
      <path d="M8 15.5h3" {...stroke(C.red, W.thin)} />
    </>
  ),
} satisfies Record<string, () => JSX.Element>;

export type IconName = keyof typeof ICONS;

/** An icon from CompareCraft's set. Decorative: name the control that holds it. */
export function Icon(props: { name: IconName; size?: number; class?: string }) {
  const size = () => props.size ?? DEFAULT_ICON_SIZE;
  return (
    <svg class={`icon ${props.class ?? ""}`} width={size()} height={size()} viewBox="0 0 24 24" aria-hidden="true">
      {ICONS[props.name]()}
    </svg>
  );
}
