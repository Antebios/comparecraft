import { For, Show } from "solid-js";
import type { PicInfo, PixResult } from "./model";

export function pictureLabel(info: PicInfo, format = info.format) {
  return `${info.width}×${info.height} · ${format}${info.hasAlpha ? " · alpha" : ""}`;
}

export interface PictureComparisonProps {
  leftLabel: string;
  rightLabel: string;
  result: Pick<PixResult, "left" | "right" | "counts"> & {
    previews: [string, string, string];
    scaled: boolean;
  };
}

export function PictureComparisonView(props: PictureComparisonProps) {
  const counts = () => props.result.counts;
  return (
    <div class="cc-text-view">
      <div class="cc-text-tools" role="status">
        <span>{counts().important.toLocaleString()} changed · {counts().same.toLocaleString()} same · {counts().leftOrphan.toLocaleString()} left only · {counts().rightOrphan.toLocaleString()} right only</span>
        <Show when={props.result.scaled}><strong>Scaled previews · Original pixels compared</strong></Show>
      </div>
      <div class="cc-pictures">
        <For each={["left", "right", "difference"] as const}>{(side, i) => {
          const label = () => side === "left" ? props.leftLabel : side === "right" ? props.rightLabel : "Difference";
          return (
            <figure>
              <figcaption class="cc-text-label" title={label()}>{label()}</figcaption>
              <div class="cc-text-meta">
                {side === "difference" ? "Red: changed · White: same · Original color: one side only" : pictureLabel(props.result[side])}
              </div>
              <img draggable={false} alt={label()} src={props.result.previews[i()]} />
            </figure>
          );
        }}</For>
      </div>
    </div>
  );
}
