import { createEffect, For, Show, type JSX } from "solid-js";

export function comparisonTitle(names: string[], fallback: string) {
  if (!names.length) return fallback;
  return names.length === 2 && names[0] === names[1] ? names[0] : names.join(" ↔ ");
}

export function SessionList<T>(props: {
  items: readonly T[];
  empty: string;
  children: (item: T) => JSX.Element;
}) {
  return (
    <Show when={props.items.length} fallback={<div class="muted small">{props.empty}</div>}>
      <ul class="session-list"><For each={props.items}>{props.children}</For></ul>
    </Show>
  );
}

export function WorkbenchTabs(props: {
  tabs: readonly { title: string; kind: string }[];
  active: number;
  select: (index: number) => void;
  disabled?: boolean;
}) {
  let strip!: HTMLDivElement;
  createEffect(() => {
    const selected = props.active;
    const tabs = props.tabs;
    queueMicrotask(() => {
      if (strip.isConnected && tabs === props.tabs) {
        strip.children[selected]?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    });
  });
  return (
    <div ref={strip} class="cc-workbench-tabs" role="tablist" aria-label="Comparison tabs">
      <For each={props.tabs}>{(tab, index) => (
        <button type="button" role="tab" aria-selected={props.active === index()} disabled={props.disabled}
          title={`${tab.title} · ${tab.kind}`} onClick={() => props.select(index())}
          onKeyDown={event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            event.stopPropagation();
            const count = props.tabs.length;
            props.select((index() + (event.key === "ArrowRight" ? 1 : -1) + count) % count);
          }}>
          <span>{tab.title}</span> <small>{tab.kind}</small>
        </button>
      )}</For>
    </div>
  );
}
