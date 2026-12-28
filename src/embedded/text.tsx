import { createSignal, onCleanup, onMount } from "solid-js";

export function createViewport(el: () => HTMLElement | undefined, rowHeight: () => number) {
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
  const range = (count: number, rowH = rowHeight(), overscan = 12) => {
    const start = Math.max(0, Math.floor(scrollTop() / rowH) - overscan);
    const end = Math.min(count, Math.ceil((scrollTop() + height()) / rowH) + overscan);
    return { start, end };
  };
  return { height, scrollTop, setScrollTop, range };
}

/** Renders a line with highlighted UTF-16 ranges. */
export function Highlighted(props: { text: string; spans?: [number, number][]; cls: string }) {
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
  return <>{parts().map((p) => (p.h ? <span class={props.cls}>{p.s}</span> : p.s))}</>;
}
