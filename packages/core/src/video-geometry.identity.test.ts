import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cleanOrient, orientFilter, orientedFrame, type Orient } from "./video-orient.js";
import { cleanCrop, cropFilter, croppedFrame, dragCrop, insideRect, type Crop } from "./video-crop.js";

/**
 * The golden cases of `kesher-core`'s `video_geometry` (apps/kesherd/crates/kesher-core/tests/video_geometry.rs): one
 * JSON line per case, `{ fn, in, out }`, `out` null for "nothing". Run with `WRITE_GOLDEN=1` to write the file again.
 */
const FIXTURE = fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/video_geometry.jsonl", import.meta.url));

function cases(): string[] {
  const out: string[] = [];
  const add = (fn: string, input: unknown, result: unknown): number => out.push(JSON.stringify({ fn, in: input, out: result ?? null }));

  const orientGiven: unknown[] = [
    null, 5, "x", [], {}, { turn: 0 }, { turn: 1 }, { turn: 2 }, { turn: 3 }, { turn: 4 }, { turn: 5 }, { turn: -1 }, { turn: -3 },
    { turn: 90 }, { turn: 180 }, { turn: 270 }, { turn: -90 }, { turn: 360 }, { turn: 450 }, { turn: 45 }, { turn: 44 }, { turn: 135 },
    { turn: 1.5 }, { turn: 0.5 }, { turn: -0.5 }, { turn: 3.5 }, { turn: "90" }, { turn: "2" }, { turn: "" }, { turn: "abc" }, { turn: " 270 " },
    { turn: true }, { turn: null }, { turn: 1e30 }, { turn: -1e30 },
    { flipH: true }, { flipV: true }, { flipH: true, flipV: true }, { flipH: "yes" }, { flipH: 1 }, { flipH: false, flipV: false },
    { turn: 1, flipH: true }, { turn: 3, flipV: true }, { turn: 2, flipH: true, flipV: true }, { turn: 90, flipH: true },
  ];
  for (const g of orientGiven) add("cleanOrient", g, cleanOrient(g));

  const orients: Array<Orient | undefined> = [undefined];
  for (let turn = 0; turn < 4; turn++) for (const flipH of [false, true]) for (const flipV of [false, true]) orients.push({ turn, ...(flipH ? { flipH } : {}), ...(flipV ? { flipV } : {}) });
  for (const o of orients) add("orientFilter", o ?? null, orientFilter(o));

  const turned = (turn: number): Orient => ({ turn });
  const frames: Array<[number, number, Array<{ src?: number; orient?: Orient }>, number]> = [
    [1920, 1080, [], 0],
    [1920, 1080, [{}], 0],
    [1920, 1080, [{ orient: turned(1) }], 0],
    [1920, 1080, [{ orient: turned(3) }, { orient: turned(1) }], 0],
    [1920, 1080, [{ orient: turned(2) }], 0],
    [1920, 1080, [{ orient: turned(1) }, {}], 0],
    [1920, 1080, [{ orient: turned(1) }], 1],
    [1920, 1080, [{ orient: turned(1), src: 1 }], 0],
    [1920, 1080, [{ orient: turned(1), src: 0 }], 0],
    [640, 480, [{ orient: turned(3) }], 0],
  ];
  for (const [w, h, segments, extras] of frames) add("orientedFrame", { w, h, segments, extras }, orientedFrame(w, h, segments, extras));

  const cropGiven: unknown[] = [
    null, 5, "x", [], {}, { x: 0, y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 1, h: 1, angle: 0 },
    { x: 0.1, y: 0.2, w: 0.5, h: 0.5 }, { x: 0.1, y: 0.2, w: 0.5, h: 0.5, angle: 10 }, { x: 0, y: 0, w: 1, h: 1, angle: 12.34 },
    { x: 0, y: 0, w: 1, h: 1, angle: 12.35 }, { x: 0, y: 0, w: 1, h: 1, angle: -12.34 }, { x: 0, y: 0, w: 1, h: 1, angle: 99 }, { x: 0, y: 0, w: 1, h: 1, angle: -99 },
    { x: 0, y: 0, w: 1, h: 1, angle: 0.04 }, { x: 0, y: 0, w: 1, h: 1, angle: -0.04 }, { x: 0, y: 0, w: 1, h: 1, angle: 0.05 },
    { x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, { x: -1, y: -1, w: 0.5, h: 0.5 }, { x: 0, y: 0, w: 0.01, h: 0.01 }, { x: 0, y: 0, w: 5, h: 5 },
    { x: 0.12345678, y: 0.33333333, w: 0.66666666, h: 0.55555555 }, { x: "0.5", y: 0.2, w: 0.3, h: 0.3 }, { x: 0.2, w: 0.3 }, { w: 0.5 }, { h: 0.5 },
    { x: 0.00004, y: 0.00005, w: 1, h: 1 }, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, { x: 0.3, y: 0.3, w: 0.7, h: 0.7 }, { angle: 5 }, { angle: 45 },
    { x: 1e300, y: -1e300, w: 1e300, h: -1e300 },
  ];
  for (const g of cropGiven) add("cleanCrop", g, cleanCrop(g));

  const aspects = [16 / 9, 1, 9 / 16, 4 / 3, 0, -1];
  const sizes: Array<[number, number]> = [[1920, 1080], [1080, 1920], [640, 640], [100, 300]];
  for (const angle of [0, 1, 5, 10, 22.5, 30, 45, -7, -45, 89.9]) {
    for (const [W, H] of sizes) for (const aspect of aspects) add("insideRect", { angle, W, H, aspect }, insideRect(angle, W, H, aspect));
  }

  const crops: Array<Crop | undefined> = [undefined, { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, { x: 0.2, y: 0.3, w: 0.4, h: 0.4, angle: 12 }, { x: 0, y: 0, w: 1, h: 1, angle: -30 }, { x: 0.9, y: 0.9, w: 0.1, h: 0.1 }];
  const handles = ["move", "n", "e", "s", "w", "nw", "ne", "se", "sw", "", "x"];
  const drags: Array<[number, number]> = [[0.1, 0.1], [-0.1, -0.1], [0.5, -0.5], [-2, 2], [0, 0], [0.3333, 0.07], [-0.95, 0.95]];
  for (const c of crops) for (const handle of handles) for (const [dx, dy] of drags) add("dragCrop", { c: c ?? null, handle, dx, dy }, dragCrop(c, handle, dx, dy));

  const filters: Array<Crop | undefined> = [
    undefined, { x: 0, y: 0, w: 1, h: 1 }, { x: 0.1, y: 0.2, w: 0.5, h: 0.5 }, { x: 0, y: 0, w: 0.8, h: 1 }, { x: 0, y: 0, w: 1, h: 0.8 }, { x: 0.25, y: 0, w: 0.75, h: 1 },
    { x: 0, y: 0, w: 1, h: 1, angle: 3 }, { x: 0, y: 0, w: 1, h: 1, angle: -3 }, { x: 0.1, y: 0.1, w: 0.7, h: 0.7, angle: 12.3 }, { x: 0, y: 0, w: 1, h: 1, angle: 45 },
    { x: 0.3333, y: 0.6667, w: 0.3333, h: 0.3333, angle: -45 }, { x: 0, y: 0.5, w: 1, h: 0.5, angle: 0.1 },
  ];
  for (const c of filters) add("cropFilter", c ?? null, cropFilter(c));

  const cropA: Crop = { x: 0.1, y: 0.1, w: 0.5, h: 0.4 };
  const cropB: Crop = { x: 0.2, y: 0.1, w: 0.5, h: 0.4 };
  const crop3: Crop = { x: 0, y: 0, w: 0.3333, h: 0.3333, angle: 5 };
  const cframes: Array<[number, number, Array<{ src?: number; orient?: Orient; crop?: Crop }>, number]> = [
    [1920, 1080, [], 0],
    [1920, 1080, [{}], 0],
    [1920, 1080, [{ crop: cropA }], 0],
    [1920, 1080, [{ crop: cropA }, { crop: cropA }], 0],
    [1920, 1080, [{ crop: cropA }, { crop: cropB }], 0],
    [1920, 1080, [{ crop: cropA }, {}], 0],
    [1920, 1080, [{ crop: cropA }], 2],
    [1920, 1080, [{ crop: cropA, src: 1 }], 0],
    [1920, 1080, [{ crop: cropA, src: 0 }], 0],
    [1920, 1080, [{ crop: cropA, orient: turned(1) }], 0],
    [1920, 1080, [{ crop: cropA, orient: turned(1) }, { crop: cropA, orient: turned(1) }], 0],
    [1920, 1080, [{ crop: cropA, orient: turned(1) }, { crop: cropA, orient: turned(3) }], 0],
    [1920, 1080, [{ crop: cropA, orient: turned(1) }, { crop: cropA }], 0],
    [1920, 1080, [{ crop: cropA, orient: turned(2) }], 0],
    [1921, 1081, [{ crop: crop3 }], 0],
    [1921, 1081, [{ crop: { x: 0, y: 0, w: 0.1, h: 0.1 } }], 0],
    [10, 10, [{ crop: { x: 0, y: 0, w: 0.1, h: 0.1 } }], 0],
    [641, 481, [{ crop: cropB, orient: turned(3) }], 0],
  ];
  for (const [w, h, segments, extras] of cframes) add("croppedFrame", { w, h, segments, extras }, croppedFrame(w, h, segments, extras));
  return out;
}

test("the golden cases of video_geometry are those of video-orient and video-crop", () => {
  const text = cases().join("\n") + "\n";
  if (process.env.WRITE_GOLDEN || !existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
  assert.equal(readFileSync(FIXTURE, "utf8"), text);
  assert.ok(text.split("\n").length > 400);
});
