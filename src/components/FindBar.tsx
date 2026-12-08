import { Show } from "solid-js";

/** Replace controls of the find bar (Find & Replace, Ctrl+H). */
export interface ReplaceProps {
  readonly value: string;
  readonly onValue: (v: string) => void;
  readonly onReplace: () => void;
  readonly onReplaceAll: () => void;
}

/** Inline find bar (Ctrl+F); Enter = find next, Shift+Enter = previous, Esc = close. */
export default function FindBar(props: {
  query: string;
  onQuery: (q: string) => void;
  matchCase: boolean;
  onMatchCase: (v: boolean) => void;
  onFind: (dir: 1 | -1) => void;
  onClose: () => void;
  status?: string;
  inputRef?: (el: HTMLInputElement) => void;
  /** Regular expression search, when the view supports it. */
  regex?: boolean;
  onRegex?: (v: boolean) => void;
  /** Shows the Replace row. */
  replace?: ReplaceProps;
}) {
  const keys = (e: KeyboardEvent, enter: () => void) => {
    if (e.key === "Enter") enter();
    else if (e.key === "Escape") props.onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div class="findbar-wrap">
      <div class="findbar">
        <span class="muted">Find</span>
        <input
          class="find-input"
          value={props.query}
          spellcheck={false}
          ref={(el) => {
            props.inputRef?.(el);
            setTimeout(() => (el.focus(), el.select()));
          }}
          onInput={(e) => props.onQuery(e.currentTarget.value)}
          onKeyDown={(e) => keys(e, () => props.onFind(e.shiftKey ? -1 : 1))}
        />
        <button class="tb-btn" title="Find Previous (Shift+F3)" onClick={() => props.onFind(-1)}>▲</button>
        <button class="tb-btn" title="Find Next (F3)" onClick={() => props.onFind(1)}>▼</button>
        <label class="muted">
          <input type="checkbox" checked={props.matchCase} onChange={(e) => props.onMatchCase(e.currentTarget.checked)} /> Match case
        </label>
        <Show when={props.onRegex}>
          <label class="muted">
            <input type="checkbox" checked={!!props.regex} onChange={(e) => props.onRegex?.(e.currentTarget.checked)} /> Regular expression
          </label>
        </Show>
        <Show when={props.status}>
          <span class="muted">{props.status}</span>
        </Show>
        <span class="spacer" />
        <button class="icon-btn" title="Close (Esc)" onClick={props.onClose}>✕</button>
      </div>
      <Show when={props.replace}>
        {(r) => (
          <div class="findbar">
            <span class="muted">Replace</span>
            <input
              class="find-input replace-input"
              value={r().value}
              spellcheck={false}
              onInput={(e) => r().onValue(e.currentTarget.value)}
              onKeyDown={(e) => keys(e, r().onReplace)}
            />
            <button class="tb-btn" title="Replace the current match and find the next one" onClick={() => r().onReplace()}>Replace</button>
            <button class="tb-btn" title="Replace every match" onClick={() => r().onReplaceAll()}>Replace All</button>
          </div>
        )}
      </Show>
    </div>
  );
}

// Characters with a meaning in regular expressions: matches "." and "(" in "a.(b"; rejects "a".
// https://regex101.com/?regex=%5B.*%2B%3F%5E%24%7B%7D()%7C%5B%5C%5D%5C%5C%5D&flags=g&testString=a.(b
const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

/** A compiled search, or an error message for an invalid regular expression. */
export function searchPattern(query: string, matchCase: boolean, regex: boolean): RegExp | string {
  try {
    const source = regex ? query : query.replace(REGEX_SPECIAL, "\\$&");
    // The user's own query, e.g. `col(ou)?r` matches "color" and "colour" and rejects "cooler".
    // https://regex101.com/?regex=col(ou)%3Fr&flags=g&testString=color%20colour%20cooler
    return new RegExp(source, matchCase ? "gu" : "giu");
  } catch (e) {
    return `Invalid regular expression: ${(e as Error).message}`;
  }
}
