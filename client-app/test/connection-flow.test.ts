import assert from "./support/assert";
import { test } from "node:test";
import { arcPoints } from "../src/scene/picking";
import {
  chordOffsets, connectionHead, connectionMotion, cumulativeDistances, dashIntensity, FLOW, flowDashOffset, flowDistance, flowIntensity, HEAD, pointAtDistance, polylineBetween,
} from "../src/scene/flow";

test("solid wires fill with flow and dashed wires carry it in their dashes", () => {
  assert.equal(connectionMotion({ dashed: false }), "flow");
  assert.equal(connectionMotion({ dashed: true }), "dashes");
});

test("a dashed wire's dashes travel at the dashed pace and share their phase at the anchor", () => {
  const period = FLOW.dash.on + FLOW.dash.off;
  /** The dash pattern's position at `along`, as the canvas reads it: along + lineDashOffset, in one period. */
  const phase = (along: number, length: number, anchor: "source" | "target", time: number) =>
    (((along + flowDashOffset(length, anchor, time)) % period) + period) % period;
  for (const anchor of ["source", "target"] as const) {
    for (const length of [70, 333, 2100]) {
      for (const time of [0, 1.234, 57]) {
        const offset = flowDashOffset(length, anchor, time);
        assert.ok(offset >= 0 && offset < period, "the offset stays within one period");
        // What is at one place now is a whole travel distance further on later.
        for (const later of [0.016, 0.4]) {
          const moved = phase(100 + FLOW.speed * FLOW.dash.pace * later, length, anchor, time + later);
          const now = phase(100, length, anchor, time);
          assert.ok(Math.min(Math.abs(moved - now), period - Math.abs(moved - now)) < 1e-6, `${anchor} ${length}: dashes move at the dashed pace`);
        }
      }
    }
  }
  // Wires anchored at one node show the same dash phase there, whatever their lengths.
  for (const time of [0.3, 9.9]) {
    const outgoing = phase(0, 410, "source", time);
    const incoming = phase(1777, 1777, "target", time);
    assert.ok(Math.min(Math.abs(outgoing - incoming), period - Math.abs(outgoing - incoming)) < 1e-6);
  }
});

test("the flow moves downstream at one constant speed without pausing", () => {
  // The whole texture translates: what is at one place now is further downstream later, by speed × time.
  for (const time of [0, 0.37, 2.5, 40]) {
    for (const distance of [-300, -12, 0, 55, 410]) {
      for (const later of [0.016, 0.5, 3]) {
        const moved = flowIntensity(distance + FLOW.speed * later, time + later);
        assert.ok(Math.abs(moved - flowIntensity(distance, time)) < 1e-9, `${distance} at ${time}s travels ${FLOW.speed * later} in ${later}s`);
      }
    }
  }
});

test("the pipe is never empty and its crests vary rather than repeat every wave", () => {
  const values = Array.from({ length: 4000 }, (_, at) => flowIntensity(at * 0.5, 0));
  const lowest = Math.min(...values), highest = Math.max(...values);
  assert.ok(lowest >= FLOW.floor - 1e-12, "light never drops below the fluid's floor");
  assert.ok(highest <= 1);
  assert.ok(highest - lowest > 0.6, "crests stand out from the stream");
  // Crest heights differ from one primary wave to the next, so the texture reads as fluid, not a dash pattern.
  const primary = FLOW.waves[0].length;
  const crests = Array.from({ length: 8 }, (_, wave) => Math.max(...values.slice(wave * primary * 2, (wave + 1) * primary * 2)));
  assert.ok(Math.max(...crests) - Math.min(...crests) > 0.05);
});

test("every wire touching the selected node carries the same flow through it", () => {
  // Outgoing wires are measured from their source and incoming wires from their target; both meet the node at 0.
  for (const length of [40, 260, 1800]) {
    assert.equal(flowDistance(0, length, "source"), 0);
    assert.equal(flowDistance(length, length, "target"), 0);
    assert.equal(flowDistance(length / 2, length, "target"), -length / 2, "an incoming wire's flow is upstream of its landing");
  }
  for (const time of [0.2, 3.3]) {
    const outgoing = flowIntensity(flowDistance(0, 500, "source"), time);
    const incoming = flowIntensity(flowDistance(1200, 1200, "target"), time);
    assert.equal(outgoing, incoming);
  }
});

test("distance along a routed arc is even, unlike stepping through its samples", () => {
  // A steep, tall arc: the shape whose packets vary most in speed.
  const points = arcPoints({ x: 0, y: 0 }, { x: 10, y: -400 }, { x: 20, y: 300 }, 24);
  const distances = cumulativeDistances(points);
  const length = distances.at(-1)!;
  assert.deepEqual(pointAtDistance(points, distances, -5), points[0]);
  assert.deepEqual(pointAtDistance(points, distances, length + 5), points.at(-1));
  const pathLength = (points: readonly { x: number; y: number }[]) =>
    points.slice(1).reduce((sum, point, at) => sum + Math.hypot(point.x - points[at]!.x, point.y - points[at]!.y), 0);
  const steps = 200;
  for (let step = 0; step < steps; step++) {
    const piece = polylineBetween(points, distances, (length * step) / steps, (length * (step + 1)) / steps);
    assert.ok(Math.abs(pathLength(piece) - length / steps) < 1e-9, `step ${step} covers an even distance along the wire`);
  }
  // Stepping through the samples, as packets do, covers uneven distances on the same arc.
  const sampleSteps = points.slice(1).map((point, at) => Math.hypot(point.x - points[at]!.x, point.y - points[at]!.y));
  assert.ok(Math.max(...sampleSteps) / Math.min(...sampleSteps) > 2);
});

test("a flow piece follows every corner of the wire, and its gradient stops follow the curve's spacing", () => {
  const points = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 10 }];
  const distances = cumulativeDistances(points);
  assert.deepEqual(distances, [0, 10, 20, 30]);
  assert.deepEqual(polylineBetween(points, distances, 5, 25), [{ x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 15, y: 10 }]);
  assert.deepEqual(polylineBetween(points, distances, 12, 18), [{ x: 10, y: 2 }, { x: 10, y: 8 }]);
  assert.deepEqual(chordOffsets([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }]), [0, 0.5, 1]);
  // Samples bunched toward the far end keep their place on the gradient line, and offsets never run backwards.
  assert.deepEqual(chordOffsets([{ x: 0, y: 0 }, { x: 8, y: 3 }, { x: 9, y: 1 }, { x: 10, y: 0 }]), [0, 0.8, 0.9, 1]);
  assert.deepEqual(chordOffsets([{ x: 0, y: 0 }, { x: 6, y: 4 }, { x: 5, y: -4 }, { x: 10, y: 0 }]), [0, 0.6, 0.6, 1]);
});

test("a dashed wire's texture moves with its dashes, and its crests are softened toward the floor", () => {
  assert.ok(FLOW.dash.pace > 0 && FLOW.dash.pace < 1, "dashes travel slower than the flow on solid wires");
  for (const time of [0, 2.2]) {
    for (const distance of [-90, 0, 140]) {
      const later = 0.3;
      const moved = dashIntensity(distance + FLOW.speed * FLOW.dash.pace * later, time + later);
      assert.ok(Math.abs(moved - dashIntensity(distance, time)) < 1e-9, "the texture keeps pace with the dashes");
      const solid = flowIntensity(distance, time * FLOW.dash.pace);
      assert.ok(Math.abs(dashIntensity(distance, time) - FLOW.floor - (solid - FLOW.floor) * FLOW.dash.contrast) < 1e-12, "crests rise a fraction as far");
    }
  }
  const values = Array.from({ length: 2000 }, (_, at) => dashIntensity(at, 0));
  assert.ok(Math.max(...values) <= FLOW.floor + (1 - FLOW.floor) * FLOW.dash.contrast + 1e-12);
  assert.ok(Math.min(...values) >= FLOW.floor - 1e-12, "troughs keep the floor");
});

test("a connection's head keeps pace with zoom, points along the wire, stands clear of its target and ends the wire", () => {
  // A wire arriving from above and the left, as they land on a plaque's top.
  const points = arcPoints({ x: 0, y: 0 }, { x: 260, y: -220 }, { x: 400, y: 300 }, 48);
  const distances = cumulativeDistances(points);
  const total = distances.at(-1)!;
  const end = points.at(-1)!;
  /** The head's length and its tip's distance from the wire's end, in screen pixels at `zoom`. */
  const measure = (zoom: number) => {
    const head = connectionHead(points, distances, zoom);
    const back = { x: (head.wings[0].x + head.wings[1].x) / 2, y: (head.wings[0].y + head.wings[1].y) / 2 };
    return { head, length: Math.hypot(head.tip.x - back.x, head.tip.y - back.y) * zoom, gap: Math.hypot(end.x - head.tip.x, end.y - head.tip.y) * zoom };
  };
  const sizes = [0.05, 0.35, 0.7, 1, 1.2, 2.5].map((zoom) => measure(zoom).length);
  for (let at = 1; at < sizes.length; at++) assert.ok(sizes[at]! >= sizes[at - 1]! - 1e-9, "the head never shrinks as the map zooms in");
  assert.ok(Math.abs(sizes[0]! - HEAD.min) < 1e-6 && Math.abs(sizes.at(-1)! - HEAD.max) < 1e-6, "it stays legible zoomed out and never outgrows the wire");
  assert.ok(Math.abs(measure(1).length - HEAD.length) < 1e-6);
  for (const zoom of [0.35, 1, 2.5]) {
    const { head, gap } = measure(zoom);
    assert.ok(gap > 1.5 && gap < HEAD.gap * (HEAD.max / HEAD.length) + 0.01, `${zoom}: the tip stands a little clear of the resource`);
    // It points along the wire's last stretch, and the wire and its flow stop inside the notch.
    const along = pointAtDistance(points, distances, head.stop);
    assert.ok(Math.hypot(along.x - head.notch.x, along.y - head.notch.y) * zoom < 0.5, `${zoom}: the wire stops at the notch`);
    assert.ok(head.stop < total, `${zoom}: the wire never reaches the tip`);
    const width = Math.hypot(head.wings[0].x - head.wings[1].x, head.wings[0].y - head.wings[1].y);
    const length = Math.hypot(head.tip.x - head.notch.x, head.tip.y - head.notch.y) / (1 - HEAD.notch);
    assert.ok(Math.abs(width / length - 2 * Math.tan(HEAD.halfAngle)) < 1e-6, `${zoom}: one shape at every size`);
  }
  // A wire too short for a full head keeps two thirds of itself.
  const short = arcPoints({ x: 0, y: 0 }, { x: 4, y: -4 }, { x: 12, y: 0 }, 12);
  const shortDistances = cumulativeDistances(short);
  const tiny = connectionHead(short, shortDistances, 0.35);
  assert.ok(tiny.stop > 0, "a short wire still shows");
});
