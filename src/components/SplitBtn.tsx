import { createSignal, onCleanup, onMount, Show, type JSX } from "solid-js";
import type { MenuEntry } from "../commands";
import { MenuList } from "./MenuList";

/**
 * A toolbar button with an attached ▾ drop-down: the main part runs the default action,
 * the arrow opens a menu of related choices.
 */
export function SplitBtn(props: {
  scope: string;
  label: string;
  title: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  items: () => MenuEntry[];
  /** Accessible name of the drop-down arrow. */
  menuLabel: string;
  /** Content of the main part; the label when omitted. */
  children?: JSX.Element;
}) {
  let root!: HTMLDivElement;
  const [menu, setMenu] = createSignal<{ x: number; y: number; origin: HTMLButtonElement; kb: boolean }>();
  const id = `split-${props.scope}-${props.label.split(" ").join("-").toLowerCase()}`;
  const close = () => {
    const origin = menu()?.origin;
    setMenu(undefined);
    origin?.focus();
  };
  const open = (origin: HTMLButtonElement, kb: boolean) => {
    if (menu()) return close();
    const r = root.getBoundingClientRect();
    setMenu({ x: r.left, y: r.bottom, origin, kb });
  };
  onMount(() => {
    const outside = (e: MouseEvent) => { if (!root.contains(e.target as Node)) setMenu(undefined); };
    const dismiss = () => setMenu(undefined);
    window.addEventListener("mousedown", outside);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    onCleanup(() => {
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    });
  });
  return (
    <div class="split-btn" ref={root}>
      <button
        class="tb-btn split-main"
        classList={{ active: !!props.active }}
        disabled={props.disabled}
        title={props.title}
        aria-label={props.label}
        onClick={() => props.onClick()}
      >
        {props.children ?? props.label}
      </button>
      <button
        class="tb-btn split-arrow"
        classList={{ active: !!props.active }}
        disabled={props.disabled}
        aria-label={props.menuLabel}
        title={props.menuLabel}
        aria-haspopup="menu"
        aria-controls={id}
        aria-expanded={!!menu()}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); open(e.currentTarget, true); } }}
        onClick={(e) => open(e.currentTarget, e.detail === 0)}
      >▾</button>
      <Show when={menu()} keyed>{(m) => (
        <div id={id}>
          <MenuList scope={props.scope} items={props.items()} pos={{ x: m.x, y: m.y }} class="ctx-menu" highlightFirst={m.kb} onClose={close} />
        </div>
      )}</Show>
    </div>
  );
}
