import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { ViewportProps } from "./model";

type LineKind = "meta" | "file" | "hunk" | "add" | "del" | "ctx";
interface PatchFile {
  name: string;
  start: number;
  added: number;
  removed: number;
}

export function parsePatch(lines: readonly string[]) {
  const files: PatchFile[] = [];
  const kinds: LineKind[] = [];
  let before = 0;
  let after = 0;
  let gitStart = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    const file = files[files.length - 1];
    if (line.startsWith("diff --git ")) {
      gitStart = i;
      before = after = 0;
      kinds.push("meta");
    } else if (hunk) {
      before = Number(hunk[1] ?? 1);
      after = Number(hunk[2] ?? 1);
      kinds.push("hunk");
    } else if (before > 0 && line.startsWith("-")) {
      before--;
      if (file) file.removed++;
      kinds.push("del");
    } else if (after > 0 && line.startsWith("+")) {
      after--;
      if (file) file.added++;
      kinds.push("add");
    } else if (line.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ")) {
      const target = lines[i + 1].slice(4).split("\t")[0];
      const name = target === "/dev/null" ? line.slice(4).split("\t")[0].replace(/^a\//, "") : target.replace(/^b\//, "");
      files.push({ name, start: gitStart < 0 ? i : gitStart, added: 0, removed: 0 });
      gitStart = -1;
      before = after = 0;
      kinds.push("file", "file");
      i++;
    } else if (line.startsWith(" ") || line === "") {
      before = Math.max(0, before - 1);
      after = Math.max(0, after - 1);
      kinds.push("ctx");
    } else kinds.push("meta");
  }
  return { files, kinds };
}

export function PatchViewer(props: ViewportProps & { label: string; lines: readonly string[] }) {
  const patch = createMemo(() => parsePatch(props.lines));
  const [current, setCurrent] = createSignal(props.initialViewport?.difference ?? 0);
  let body!: HTMLDivElement;
  const go = (index: number) => {
    const file = patch().files[index];
    if (!file) return;
    setCurrent(index);
    body.scrollTop = body.children[file.start].getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
  };
  onMount(() => {
    const saved = props.initialViewport;
    if (saved) {
      const restore = () => body.scrollTo(saved.left, saved.top);
      restore();
      const frame = requestAnimationFrame(restore);
      onCleanup(() => cancelAnimationFrame(frame));
    }
    props.onReady?.(() => ({
      difference: current(), top: Math.max(0, Math.round(body.scrollTop)),
      left: Math.max(0, Math.round(body.scrollLeft)), right: 0,
    }));
  });
  return (
    <div class="cc-text-view">
      <div class="cc-text-label" title={props.label}>{props.label}</div>
      <div class="cc-text-tools">
        <button type="button" aria-disabled={current() <= 0} onClick={() => go(current() - 1)}>Previous file</button>
        <button type="button" aria-disabled={current() + 1 >= patch().files.length} onClick={() => go(current() + 1)}>Next file</button>
        <span role="status">{patch().files.length ? `File ${current() + 1} of ${patch().files.length}` : "No unified file headers found. Showing plain patch text."}</span>
      </div>
      <div class="cc-patch">
        <Show when={patch().files.length}>
          <div class="cc-patch-files">
            <For each={patch().files}>{(file, i) => (
              <button type="button" title={file.name} aria-current={current() === i()} onClick={() => go(i())}>
                <span>{file.name}</span> +{file.added} −{file.removed}
              </button>
            )}</For>
          </div>
        </Show>
        <div class="cc-patch-body" tabIndex={0} role="region" aria-label="Patch contents" ref={body}>
          <For each={props.lines}>{(line, index) => <div class={`pl-${patch().kinds[index()]}`}>{line || " "}</div>}</For>
        </div>
      </div>
    </div>
  );
}
