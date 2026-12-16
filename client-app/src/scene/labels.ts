import type { Viewport } from "./camera";
import { acceptCards, type CardHit } from "./picking";

/** A fixed caption above each plaque, in projected world units. */
export const NODE_CAPTION = { width: 160, offset: -64, height: 40, minOpacity: 0.25, hoverDuration: 0.12 } as const;
/** The deployment tag sits on the plinth's front edge, separate from its name. */
export const NODE_DEPLOYMENT_TAG = { offset: 10, height: 15 } as const;
export type LabelRect = Omit<CardHit, "id">;

/** Screen-space section labels retain legible type instead of following a terrain face. */
export const SUBNET_LABEL = { fontSize: 13, fullSizeZoom: 0.65, fullOpacityZoom: 0.5, fadeStartZoom: 0.08, minOpacity: 0.5, height: 28, padding: 10, cue: 12, radius: 6, gap: 6, minSpacing: 4, endCapBalance: 0.5 } as const;

/**
 * Align the card's bottom-left corner with the middle of its zone's top-right rim.
 * `captions` are the resource names standing on the same network: they keep their
 * fixed slots, so the heading makes room for them along its own rim (see `railSlide`).
 */
export function subnetLabelRect(anchor: { x: number; y: number }, width: number, height: number, scale: number, rimEndX = Infinity, previous?: LabelRect, captions: readonly LabelRect[] = []): LabelRect {
  const gap = SUBNET_LABEL.gap * scale;
  const desiredX = anchor.x + gap;
  const correction = Math.min(0, rimEndX + gap - width - desiredX);
  const x = desiredX + correction * SUBNET_LABEL.endCapBalance;
  // Balance the trailing name between its midpoint and the VPC end cap, moving
  // along the rim's 1:2 slope. This bound is terrain, never viewport.
  const rect = { x, y: anchor.y - gap / 2 - height + (x - anchor.x - gap) / 2, width, height };
  const spacing = Math.max(SUBNET_LABEL.minSpacing, gap);
  if (previous && rectanglesOverlap(rect, previous, spacing)) {
    // The smallest down/right slide that clears the previous name along this
    // same rail. Min/max keep the solution continuous through zoom changes.
    const slide = Math.max(0, Math.min(previous.x + previous.width + spacing - rect.x, 2 * (previous.y + previous.height + spacing - rect.y)));
    rect.x += slide;
    rect.y += slide / 2;
  }
  if (captions.length) {
    const slide = railSlide(rect, captions, spacing, previous);
    rect.x += slide;
    rect.y += slide / 2;
  }
  return rect;
}

/**
 * The shortest move along a rim's 1:2 rail (`+s` is down-right) that clears every
 * obstacle by `spacing`, never sliding back past `previous`. Each obstacle forbids
 * one open interval of slides; the answer is 0 or one of those interval ends, so a
 * name moves continuously while an obstacle grows or shrinks through zoom.
 */
export function railSlide(rect: LabelRect, obstacles: readonly LabelRect[], spacing: number, previous?: LabelRect): number {
  const blocked = (other: LabelRect): [number, number] => [
    Math.max(other.x - spacing - rect.width - rect.x, 2 * (other.y - spacing - rect.height - rect.y)),
    Math.min(other.x + other.width + spacing - rect.x, 2 * (other.y + other.height + spacing - rect.y)),
  ];
  const intervals = obstacles.map(blocked).filter(([low, high]) => low < high);
  // Headings keep their band order: sliding up-left may close on the previous heading
  // but never pass it, and a heading behind a previous one that slid moves after it.
  const floor = previous ? blocked(previous)[1] : -Infinity;
  const free = (slide: number) => slide >= floor && intervals.every(([low, high]) => slide <= low || slide >= high);
  let best = 0;
  let found = free(0);
  for (const slide of [floor, ...intervals.flat()]) {
    if (!free(slide)) continue;
    // Ties keep the existing down-right direction.
    if (!found || Math.abs(slide) < Math.abs(best) || (Math.abs(slide) === Math.abs(best) && slide > best)) best = slide;
    found = true;
  }
  return best;
}

/** Let names shrink more gently than the scene, without oversized screen-fixed labels. */
export function nodeCaptionPresentation(zoom: number): { scale: number; detail: number; gap: number } {
  const progress = Math.max(0, Math.min(1, (zoom - 0.18) / (0.85 - 0.18)));
  const scale = zoom < 0.9 ? 0.9 * Math.pow(zoom / 0.9, 0.65) : Math.min(1.2, zoom);
  return { scale, detail: progress * progress * (3 - 2 * progress), gap: 3 * Math.min(1, zoom / 0.9) };
}

/** Full readable type in detail views, with node-caption scaling and a later overview fade. */
export function subnetLabelPresentation(zoom: number): { scale: number; alpha: number; plateAlpha: number } {
  const { scale } = nodeCaptionPresentation(zoom);
  const progress = Math.max(0, Math.min(1, (zoom - SUBNET_LABEL.fadeStartZoom) / (SUBNET_LABEL.fullOpacityZoom - SUBNET_LABEL.fadeStartZoom)));
  const detail = progress * progress * (3 - 2 * progress);
  const alpha = SUBNET_LABEL.minOpacity + (1 - SUBNET_LABEL.minOpacity) * detail;
  return { scale: Math.min(1, scale / nodeCaptionPresentation(SUBNET_LABEL.fullSizeZoom).scale), alpha, plateAlpha: alpha * alpha };
}

export function rectanglesOverlap(a: LabelRect, b: LabelRect, gap = 3): boolean {
  return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap &&
    a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
}

/**
 * Captions stay attached to their plinths. Never move one in response to hover,
 * wires or zoom: suppress a caption if its fixed slot is obstructed instead.
 * A viewport edge is not an obstruction: the canvas clips a caption that crosses
 * it, as it clips the building beneath. Subnet headings make room for captions
 * (`railSlide`), so they are not obstructions either.
 * Hover/inspector details retain the full name at every zoom.
 */
export function visibleNodeCaptions<T extends CardHit & { priority: number; order: number }>(
  candidates: readonly T[], obstacles: readonly LabelRect[], viewport: Viewport, gap = 3,
): T[] {
  return acceptCards(candidates.filter((card) => card.x + card.width > 0 && card.y + card.height > 0 &&
    card.x < viewport.width && card.y < viewport.height &&
    obstacles.every((obstacle) => !rectanglesOverlap(card, obstacle, gap))), gap);
}
