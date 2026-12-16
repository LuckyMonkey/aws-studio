import type { Point } from "./camera";

/**
 * How a lit connection moves. Every lit connection carries the same flow: a luminous texture moving toward its
 * target at one steady speed, like fluid under constant pressure.
 *
 * A solid wire (routes, events, resource interactions) is filled with it. A dashed wire (inputs, environment,
 * secrets, structure) keeps its dashes, and the dashes themselves travel with the flow, carrying it in measured
 * doses: values delivered, rather than continuous traffic.
 */
export type ConnectionMotion = "flow" | "dashes";

export function connectionMotion(style: { readonly dashed: boolean }): ConnectionMotion {
  return style.dashed ? "dashes" : "flow";
}

/**
 * The flow's texture, in world units, so it scales with the map instead of sliding as the camera zooms.
 * Three waves at unrelated lengths add up to an irregular, slowly repeating texture. They all travel at the
 * same speed, so the texture moves as one body of fluid rather than shimmering in place.
 */
export const FLOW = {
  /** World units a second, the same on every wire. */
  speed: 115,
  waves: [
    { length: 97, weight: 0.62, sharpness: 3, shift: 0 },
    { length: 59, weight: 0.36, sharpness: 2, shift: 1.9 },
    { length: 23, weight: 0.12, sharpness: 1, shift: 4.1 },
  ],
  /** The fluid's brightness between crests: the pipe is never empty. */
  floor: 0.16,
  /** Below 1, lifts ordinary crests toward the brightest so the texture keeps its contrast. */
  lift: 0.75,
  /**
   * A dashed wire's dash and gap, in world units, so they keep their spacing and phase through zoom. Its dashes
   * and the texture inside them travel at `pace` times the flow's speed, and its crests stand `contrast` times
   * as far above the floor: a quieter delivery of values beside the traffic on solid wires.
   */
  dash: { on: 16, off: 10, pace: 0.5, contrast: 0.2 },
} as const;

/**
 * The fluid's brightness, from 0 to 1, at `distance` downstream of the wire's anchor at `time`.
 * The anchor is the end the flow is measured from. Wires that share an anchor carry the same texture
 * through it at every moment, so everything entering or leaving one node flows in unison.
 */
export function flowIntensity(distance: number, time: number): number {
  const position = distance - FLOW.speed * time;
  let total = 0;
  for (const wave of FLOW.waves) {
    const crest = 0.5 + 0.5 * Math.cos((2 * Math.PI * position) / wave.length + wave.shift);
    total += wave.weight * Math.pow(crest, wave.sharpness);
  }
  // Scaled rather than clipped, so crests keep their differing heights; the brightest is where waves coincide.
  return FLOW.floor + (1 - FLOW.floor) * Math.pow(total / WEIGHT, FLOW.lift);
}

const WEIGHT = FLOW.waves.reduce((sum, wave) => sum + wave.weight, 0);

/**
 * Distance along a wire of `length` measured from its anchor: the source when the flow is measured from
 * where it leaves, otherwise the target, where it lands.
 */
export function flowDistance(along: number, length: number, anchor: "source" | "target"): number {
  return anchor === "source" ? along : along - length;
}

/** A dashed wire's brightness: the flow's texture at the dashes' pace, with its crests softened toward the floor. */
export function dashIntensity(distance: number, time: number): number {
  return FLOW.floor + (flowIntensity(distance, time * FLOW.dash.pace) - FLOW.floor) * FLOW.dash.contrast;
}

/**
 * The canvas `lineDashOffset` that makes a dashed wire's dashes travel with its texture: the dash pattern at
 * `along` is the pattern at `flowDistance(along) - speed × pace × time`, so dashes move toward the target at the
 * dashed pace and every wire sharing an anchor has the same phase there. Reduced to one period for precision.
 */
export function flowDashOffset(length: number, anchor: "source" | "target", time: number): number {
  const period = FLOW.dash.on + FLOW.dash.off;
  const offset = flowDistance(0, length, anchor) - FLOW.speed * FLOW.dash.pace * time;
  return ((offset % period) + period) % period;
}

/**
 * A lit connection's head, in CSS pixels at zoom 1. Wires keep one screen width at every zoom while the
 * resources they point at scale with it, so the head follows the square root of zoom between `min` and `max`:
 * it keeps pace with its target without outgrowing the wire. Its back is notched (`notch` of its length), and
 * the wire and its flow stop there, so the head is one clean shape that neither the wire's cap nor the flow's
 * bright core runs through. Its tip stands `gap` clear of the resource, so it points at the plaque rather than
 * into its selection ring.
 */
export const HEAD = { length: 8.5, min: 7, max: 13, growth: 0.5, halfAngle: 0.44, notch: 0.28, gap: 2 } as const;

export interface ConnectionHead {
  readonly tip: Point;
  readonly wings: readonly [Point, Point];
  readonly notch: Point;
  /** Distance along the wire where the wire and its flow stop, inside the notch. */
  readonly stop: number;
}

/**
 * Where a lit connection's head stands, in world units, with the camera at `zoom`. It lies along the chord of
 * the curve beneath it, so it sits on the wire's last stretch, and a short wire's head takes at most a third of it.
 */
export function connectionHead(points: readonly Point[], distances: readonly number[], zoom: number): ConnectionHead {
  const total = distances[distances.length - 1] ?? 0;
  const scale = Math.min(HEAD.max, Math.max(HEAD.min, HEAD.length * zoom ** HEAD.growth)) / HEAD.length;
  const length = Math.min((HEAD.length * scale) / zoom, total / 3);
  const at = Math.max(0, total - Math.min((HEAD.gap * scale) / zoom, total / 12));
  const tip = pointAtDistance(points, distances, at);
  const back = pointAtDistance(points, distances, Math.max(0, at - length));
  const span = Math.hypot(tip.x - back.x, tip.y - back.y) || 1;
  const ux = (tip.x - back.x) / span, uy = (tip.y - back.y) / span;
  const half = length * Math.tan(HEAD.halfAngle);
  const baseX = tip.x - ux * length, baseY = tip.y - uy * length;
  return {
    tip,
    wings: [{ x: baseX - uy * half, y: baseY + ux * half }, { x: baseX + uy * half, y: baseY - ux * half }],
    notch: { x: tip.x - ux * length * (1 - HEAD.notch), y: tip.y - uy * length * (1 - HEAD.notch) },
    stop: Math.max(0, at - length * (1 - HEAD.notch)),
  };
}

/** Distance along the polyline to each of its points. */
export function cumulativeDistances(points: readonly Point[]): number[] {
  const distances = [0];
  for (let at = 1; at < points.length; at++) {
    const a = points[at - 1]!, b = points[at]!;
    distances.push(distances[at - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  return distances;
}

/** The segment holding `distance`: the last index whose distance does not exceed it. */
function segmentAt(distances: readonly number[], distance: number): number {
  let low = 0, high = distances.length - 2;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (distances[middle]! <= distance) low = middle; else high = middle - 1;
  }
  return Math.max(0, low);
}

/** The point `distance` along the polyline, clamped to its ends. Constant speed in world units. */
export function pointAtDistance(points: readonly Point[], distances: readonly number[], distance: number): Point {
  const total = distances[distances.length - 1] ?? 0;
  if (points.length < 2 || distance <= 0) return points[0] ?? { x: 0, y: 0 };
  if (distance >= total) return points[points.length - 1]!;
  const at = segmentAt(distances, distance);
  const a = points[at]!, b = points[at + 1]!;
  const span = distances[at + 1]! - distances[at]!;
  const t = span > 0 ? (distance - distances[at]!) / span : 0;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** The part of the polyline between two distances, including every corner inside it. */
export function polylineBetween(points: readonly Point[], distances: readonly number[], from: number, to: number): Point[] {
  const start = pointAtDistance(points, distances, from), end = pointAtDistance(points, distances, to);
  const inner: Point[] = [];
  for (let at = 1; at < points.length - 1; at++) {
    const distance = distances[at]!;
    if (distance > from && distance < to) inner.push(points[at]!);
  }
  return [start, ...inner, end];
}

/**
 * Where each sample along a curved piece falls on the straight gradient line from its first point to its
 * last, from 0 to 1 and never decreasing, so a linear gradient's stops follow the curve's own spacing.
 */
export function chordOffsets(samples: readonly Point[]): number[] {
  const a = samples[0]!, b = samples[samples.length - 1]!;
  const dx = b.x - a.x, dy = b.y - a.y, squared = dx * dx + dy * dy;
  let previous = 0;
  return samples.map((point, at) => {
    if (at === samples.length - 1) return 1;
    const offset = squared > 0 ? ((point.x - a.x) * dx + (point.y - a.y) * dy) / squared : at / (samples.length - 1);
    previous = Math.max(previous, Math.min(1, offset));
    return previous;
  });
}
