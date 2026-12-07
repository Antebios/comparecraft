import { open, save } from "../host";
import { dropTarget, type DropItem } from "../fileDrop";
import { createEffect, createSignal, Index, onCleanup, onMount, Show, type JSX } from "solid-js";
import { editorRowHeight } from "../settings";
import { clipSpans } from "../wrap";
export { editorRowHeight };

export function PathBar(props: {
  value: string;
  onCommit: (path: string) => void;
  folder?: boolean;
  placeholder?: string;
  title?: string | null;
  readOnly?: boolean;
  dirty?: boolean;
  saveDialog?: boolean;
  info?: JSX.Element;
  /** Shows a per-side "Save" button, enabled while the side has unsaved changes. */
  onSave?: () => void;
  saveTitle?: string;
  /** Side index this box sets (left 0, right 1, base 2), for drops on the surrounding view. */
  side?: number;
  /** What a dropped item may be; by default a folder for folder boxes, else a file. */
  dropKind?: "file" | "folder" | "any";
}) {
  const [text, setText] = createSignal(props.value);
  createEffect(() => setText(props.value));
  const browse = async () => {
    const picked = props.saveDialog
      ? await save({ defaultPath: props.value || undefined })
      : await open({ directory: !!props.folder, multiple: false, defaultPath: props.value || undefined });
    if (typeof picked === "string") {
      setText(picked);
      props.onCommit(picked);
    }
  };
  // One item of the right kind sets this box; anything else goes to the enclosing view.
  const kind = () => props.dropKind ?? (props.folder ? "folder" : "file");
  const takes = (items: DropItem[]) =>
    items.length === 1 && (items[0].dir === undefined || kind() === "any" || (items[0].exists !== false && items[0].dir === (kind() === "folder")));
  return (
    <div
      class="pathbar"
      classList={{ dirty: !!props.dirty }}
      data-side={props.side}
      ref={(el) => dropTarget(el, { accepts: takes, drop: (items) => props.onCommit(items[0].path) })}
    >
      {props.title ? (
        <div class="path-title" title={props.value}>
          {props.title}
        </div>
      ) : (
        <input
          class="path-input"
          value={text()}
          placeholder={props.placeholder ?? (props.folder ? "Folder path…" : "File path…")}
          spellcheck={false}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") props.onCommit(text().trim());
          }}
          onBlur={() => {
            if (text().trim() !== props.value) props.onCommit(text().trim());
          }}
        />
      )}
      {props.readOnly && <span class="badge" title="Read-only">RO</span>}
      {props.dirty && <span class="badge warn" title="Unsaved changes">●</span>}
      <button class="icon-btn" title="Browse…" onClick={browse}>
        …
      </button>
      {props.onSave && (
        <button class="icon-btn path-save" title={props.saveTitle ?? "Save"} disabled={!props.dirty || props.readOnly} onClick={() => props.onSave!()}>
          💾
        </button>
      )}
      {props.info}
    </div>
  );
}

export function Btn(props: {
  onClick: () => void;
  title: string;
  children: JSX.Element;
  disabled?: boolean;
  active?: boolean;
  kbd?: string;
}) {
  return (
    <button
      class="tb-btn"
      classList={{ active: !!props.active }}
      disabled={props.disabled}
      title={props.kbd ? `${props.title} (${props.kbd})` : props.title}
      onClick={() => props.onClick()}
    >
      {props.children}
    </button>
  );
}

/** Tracks size of a scroll container and computes a virtual window. */
export function useViewport(el: () => HTMLElement | undefined) {
  const [height, setHeight] = createSignal(600);
  const [scrollTop, setScrollTop] = createSignal(0);
  onMount(() => {
    const e = el();
    if (!e) return;
    const ro = new ResizeObserver(() => setHeight(e.clientHeight));
    ro.observe(e);
    setHeight(e.clientHeight);
    onCleanup(() => ro.disconnect());
  });
  const range = (count: number, rowH = editorRowHeight(), overscan = 12) => {
    const start = Math.max(0, Math.floor(scrollTop() / rowH) - overscan);
    const end = Math.min(count, Math.ceil((scrollTop() + height()) / rowH) + overscan);
    return { start, end };
  };
  return { height, scrollTop, setScrollTop, range };
}

/** CSS classes that draw a visible-whitespace marker over each space and tab. */
const WS_CLASS: Readonly<Record<string, string>> = { " ": "ws-sp", "\t": "ws-tab" };

/** Text with each space and tab wrapped in a marker span; the characters themselves are unchanged. */
function withWhitespace(text: string): JSX.Element {
  // "a b\tc" -> ["a", " ", "b", "\t", "c"]: each space or tab on its own, other runs kept together.
  const parts: string[] = [];
  for (const c of text) {
    const last = parts.length - 1;
    if (c in WS_CLASS || last < 0 || parts[last] in WS_CLASS) parts.push(c);
    else parts[last] += c;
  }
  return parts.map((p) => (p in WS_CLASS ? <span class={WS_CLASS[p]}>{p}</span> : p));
}

/** A line's end-of-line marker for Visible Whitespace, e.g. "CRLF"; drawn by CSS so copying skips it. */
export function EolMark(props: { eol: string }): JSX.Element {
  return <span class="ws-eol" data-eol={props.eol} aria-hidden="true" />;
}

/** Renders a line with highlighted UTF-16 ranges; `ws` marks spaces and tabs (View > Visible Whitespace). */
export function Highlighted(props: { text: string; spans?: [number, number][]; cls: string; ws?: boolean }) {
  const parts = () => {
    const t = props.text;
    const sp = props.spans;
    if (!sp || sp.length === 0) return [{ s: t, h: false }];
    const out: { s: string; h: boolean }[] = [];
    let pos = 0;
    for (const [a, b] of sp) {
      if (a > pos) out.push({ s: t.slice(pos, a), h: false });
      out.push({ s: t.slice(a, b), h: true });
      pos = b;
    }
    if (pos < t.length) out.push({ s: t.slice(pos), h: false });
    return out;
  };
  const show = (s: string): JSX.Element => (props.ws ? withWhitespace(s) : s);
  return <>{parts().map((p) => (p.h ? <span class={props.cls}>{show(p.s)}</span> : show(p.s)))}</>;
}

/**
 * `Highlighted` split into one block per visual line at the UTF-16 offsets in `starts`.
 * `eol` is a line-ending marker drawn after the text, at the end of the last visual line.
 */
export function WrappedText(props: { text: string; starts: number[]; spans?: [number, number][]; cls: string; ws?: boolean; eol?: string }) {
  return (
    <Show
      when={props.starts.length > 1}
      fallback={
        <>
          <Highlighted text={props.text} spans={props.spans} cls={props.cls} ws={props.ws} />
          <Show when={props.eol}>{(eol) => <EolMark eol={eol()} />}</Show>
        </>
      }
    >
      <Index each={props.starts}>
        {(start, i) => {
          const end = () => props.starts[i + 1] ?? props.text.length;
          return (
            <span class="seg">
              <Highlighted text={props.text.slice(start(), end())} spans={clipSpans(props.spans, start(), end())} cls={props.cls} ws={props.ws} />
              <Show when={props.eol && i === props.starts.length - 1}>
                <EolMark eol={props.eol!} />
              </Show>
            </span>
          );
        }}
      </Index>
    </Show>
  );
}

/** Moves focus into a dialog when it opens, keeps Tab inside it and restores focus on close. */
export function trapFocus(el: HTMLElement) {
  const prev = document.activeElement as HTMLElement | null;
  const focusables = () =>
    [...el.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter(
      (x) => !(x as HTMLButtonElement).disabled && x.offsetParent !== null,
    );
  setTimeout(() => {
    if (el.contains(document.activeElement)) return;
    const f = focusables();
    (f.find((x) => !x.classList.contains("icon-btn")) ?? f[0] ?? el).focus();
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const f = focusables();
    if (!f.length) return;
    const i = f.indexOf(document.activeElement as HTMLElement);
    if (e.shiftKey && (i <= 0)) (e.preventDefault(), f[f.length - 1].focus());
    else if (!e.shiftKey && (i === -1 || i === f.length - 1)) (e.preventDefault(), f[0].focus());
  };
  el.addEventListener("keydown", onKey);
  onCleanup(() => {
    el.removeEventListener("keydown", onKey);
    if (prev && document.contains(prev)) prev.focus();
  });
}

export function Modal(props: { title: string; onClose: () => void; children: JSX.Element; wide?: boolean }) {
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") props.onClose();
  };
  onMount(() => window.addEventListener("keydown", onKey));
  onCleanup(() => window.removeEventListener("keydown", onKey));
  return (
    <div class="modal-backdrop" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div class="modal" classList={{ wide: !!props.wide }} tabIndex={-1} ref={(el) => onMount(() => trapFocus(el))}>
        <div class="modal-head">
          <span>{props.title}</span>
          <button class="icon-btn" onClick={props.onClose}>
            ✕
          </button>
        </div>
        <div class="modal-body">{props.children}</div>
      </div>
    </div>
  );
}
