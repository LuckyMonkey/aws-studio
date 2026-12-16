import assert from "./support/assert";
import { test } from "node:test";
import { NODE_CAPTION, SUBNET_LABEL, nodeCaptionPresentation, railSlide, rectanglesOverlap, subnetLabelPresentation, subnetLabelRect, visibleNodeCaptions } from "../src/scene/labels";

test("subnet headings retain mid-range contrast and fade continuously into a compact overview", () => {
  assert.equal(subnetLabelPresentation(0.5).alpha, 1);
  assert.equal(subnetLabelPresentation(0.08).alpha, 0.5);
  const nodeAlpha = NODE_CAPTION.minOpacity + (1 - NODE_CAPTION.minOpacity) * nodeCaptionPresentation(0.45).detail;
  assert.ok(subnetLabelPresentation(0.45).alpha > nodeAlpha, "subnet names stay visible longer as the map zooms out");
  let previous = subnetLabelPresentation(0.05);
  for (let zoom = 0.06; zoom <= 1; zoom += 0.01) {
    const current = subnetLabelPresentation(zoom);
    assert.ok(current.alpha >= previous.alpha && current.alpha - previous.alpha < 0.025);
    assert.ok(current.scale >= previous.scale && current.plateAlpha <= current.alpha);
    previous = current;
  }
});

test("subnet cards anchor their bottom-left corner near the middle of the top-right rim", () => {
  const anchor = { x: 200, y: 150 };
  for (const zoom of [0.05, 0.18, 0.45, 1, 2.5]) {
    const { scale } = subnetLabelPresentation(zoom);
    const rect = subnetLabelRect(anchor, 120 * scale, 28 * scale, scale);
    assert.ok(Math.abs(rect.x - anchor.x - SUBNET_LABEL.gap * scale) < 0.0001);
    assert.ok(Math.abs(rect.y + rect.height - anchor.y + SUBNET_LABEL.gap * scale / 2) < 0.0001, "the lower-left corner stays by the zone midpoint at every zoom");
    const longer = subnetLabelRect(anchor, 200 * scale, 28 * scale, scale);
    assert.equal(longer.x, rect.x, "longer names grow to the right without detaching their corner anchor");
    const panned = subnetLabelRect({ x: anchor.x - 400, y: anchor.y + 300 }, rect.width, rect.height, scale);
    assert.ok(Math.abs(panned.x - rect.x + 400) < 0.0001 && Math.abs(panned.y - rect.y - 300) < 0.0001);
  }
});

test("the trailing heading balances its midpoint and the painted VPC end cap along the rim", () => {
  const anchor = { x: 350, y: 200 }, width = 120, height = 28;
  const free = subnetLabelRect(anchor, width, height, 1);
  const capped = subnetLabelRect(anchor, width, height, 1, 400);
  const fullyCappedX = 400 + SUBNET_LABEL.gap - width;
  assert.equal(capped.x, (free.x + fullyCappedX) / 2, "the trailing name sits halfway between the two placements");
  assert.equal(capped.y - free.y, (capped.x - free.x) / 2, "the heading stays beside the same rim rather than drifting horizontally");
  const publicAnchor = { x: 100, y: 75 };
  assert.deepEqual(subnetLabelRect(publicAnchor, width, height, 1, 400), subnetLabelRect(publicAnchor, width, height, 1), "earlier headings keep their corner alignment");
  const panned = subnetLabelRect({ x: anchor.x - 800, y: anchor.y + 300 }, width, height, 1, 400 - 800);
  assert.equal(panned.x, capped.x - 800);
  assert.equal(panned.y, capped.y + 300, "the end cap belongs to terrain, so viewport edges never relocate it");
});

test("zoomed-out subnet headings keep a minimum gap and move continuously along the same rim", () => {
  let last: ReturnType<typeof subnetLabelRect>[] | undefined;
  for (let step = 50; step <= 1500; step++) {
    const zoom = step / 1000, { scale } = subnetLabelPresentation(zoom);
    const gap = Math.max(SUBNET_LABEL.minSpacing, SUBNET_LABEL.gap * scale);
    const placed: ReturnType<typeof subnetLabelRect>[] = [];
    for (const [at, x] of [0, 144, 352].entries()) {
      const rect = subnetLabelRect({ x: x * zoom, y: x * zoom / 2 }, (110 + at * 5) * scale, 28 * scale, scale, 448 * zoom, placed.at(-1));
      if (placed.length) assert.ok(!rectanglesOverlap(rect, placed.at(-1)!, gap - 0.0001), "Private and Isolated never ride against each other");
      if (last) assert.ok(Math.hypot(rect.x - last[at]!.x, rect.y - last[at]!.y) < 1, "small zoom changes never trigger a discrete label jump");
      placed.push(rect);
    }
    last = placed;
  }
});

test("a heading makes room for resource names by the shortest slide along its own rim", () => {
  const anchor = { x: 200, y: 150 }, width = 110, height = 28;
  const free = subnetLabelRect(anchor, width, height, 1);
  assert.deepEqual(subnetLabelRect(anchor, width, height, 1, Infinity, undefined, []), free, "no names, no slide");
  // A back-row name reaching up into the heading from below and to the left.
  const caption = { x: free.x - 60, y: free.y + free.height - 10, width: 100, height: 22 };
  const spacing = Math.max(SUBNET_LABEL.minSpacing, SUBNET_LABEL.gap);
  const moved = subnetLabelRect(anchor, width, height, 1, Infinity, undefined, [caption]);
  assert.ok(!rectanglesOverlap(moved, caption, spacing - 1e-9), "the heading clears the name");
  assert.ok(Math.abs(moved.y - free.y - (moved.x - free.x) / 2) < 1e-9, "it stays on its rim's 1:2 rail");
  assert.ok(moved.x < free.x, "rising up-left by the overlap is shorter than passing the whole name");
  // Never back past the previous heading: with it just up-left, the only room is further down-right.
  const previous = { ...free, x: free.x - width - spacing + 10, y: free.y - height - spacing };
  const blocked = railSlide(free, [caption], spacing, previous);
  const after = { ...free, x: free.x + blocked, y: free.y + blocked / 2 };
  assert.ok(blocked > 0 && !rectanglesOverlap(after, caption, spacing - 1e-9) && !rectanglesOverlap(after, previous, spacing - 1e-9));
  // The slide grows from zero as a name grows into the heading through zoom, without a jump.
  let last = 0;
  for (let reach = -6; reach <= 12; reach += 0.25) {
    const slide = railSlide(free, [{ ...caption, y: free.y + free.height - reach }], spacing);
    assert.ok(Math.abs(slide - last) <= 0.5 + 1e-9, `continuous at ${reach}`);
    last = slide;
  }
});

test("headings clear every name along a crowded rim, in order", () => {
  for (let seed = 1; seed <= 200; seed++) {
    let random = seed;
    const next = () => (random = (random * 16807) % 2147483647) / 2147483647;
    const captions = Array.from({ length: 6 }, (_, at) => ({ x: at * 64 + next() * 40, y: at * 32 + next() * 20, width: 50 + next() * 90, height: 22 }));
    const placed: ReturnType<typeof subnetLabelRect>[] = [];
    for (const x of [40, 160, 300]) {
      const rect = subnetLabelRect({ x, y: x / 2 }, 110, 28, 1, Infinity, placed.at(-1), captions);
      const spacing = Math.max(SUBNET_LABEL.minSpacing, SUBNET_LABEL.gap);
      assert.ok(captions.every(caption => !rectanglesOverlap(rect, caption, spacing - 1e-9)), `seed ${seed}: no heading covers a name`);
      if (placed.length) assert.ok(!rectanglesOverlap(rect, placed.at(-1)!, spacing - 1e-9) && rect.x >= placed.at(-1)!.x, `seed ${seed}: headings keep their order`);
      placed.push(rect);
    }
  }
});

test("captions keep their exact anchor and omit obstructed slots without moving neighbours", () => {
  const captions = [
    { id: "left", x: 30, y: 100, width: 100, height: 22, order: 0, priority: 0 },
    { id: "right", x: 160, y: 100, width: 100, height: 22, order: 1, priority: 0 },
  ];
  const viewport = { width: 320, height: 240 };
  assert.deepEqual(visibleNodeCaptions(captions, [], viewport), captions);
  assert.deepEqual(visibleNodeCaptions(captions, [{ x: 150, y: 90, width: 30, height: 50 }], viewport), [captions[0]]);
  assert.deepEqual(visibleNodeCaptions([captions[0]!], [], viewport), [captions[0]], "filtering the map never relocates a remaining caption");
});

test("caption bounds respect icons, badges and controls; the canvas clips names at viewport edges", () => {
  const captions = Array.from({ length: 5 }, (_, order) => ({ id: String(order), x: order * 80 - 20, y: 80, width: 60, height: 22, priority: 0, order }));
  const visible = visibleNodeCaptions(captions, [{ x: 65, y: 70, width: 30, height: 40 }], { width: 300, height: 180 });
  assert.deepEqual(visible.map((card) => card.id), ["0", "2", "3"], "names crossing an edge stay in their slots; wholly hidden ones are not placed");
});
