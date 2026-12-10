import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanCrop, cropFilter, croppedFrame, dragCrop, insideRect } from "./video-crop.js";
import { checkSegments, cutArgs, cutVideo, probeMedia } from "./video-cut.js";
import { videoEditTools } from "./video-edit-tools.js";
// @ts-expect-error plain browser script, it sets globalThis.KCrop
import "../../../plugins/video-editor/ui/crop.js";

type C = { x: number; y: number; w: number; h: number; angle?: number };
type View = { turn: string; scale: string; clip(w: number, h: number): string };
const K = (globalThis as unknown as { KCrop: { clean(x: unknown): C | undefined; insideRect: typeof insideRect; straighten(c: C | undefined, a: number, W: number, H: number): C | undefined; shape(c: C | undefined, r: string, W: number, H: number): C | undefined; sides(c: C | undefined): { l: number; t: number; r: number; b: number }; setSide(c: C | undefined, s: string, p: number): C | undefined; drag(c: C | undefined, h: string, dx: number, dy: number): C | undefined; frameDelta(px: number, py: number, a: number, ow: number, oh: number): { dx: number; dy: number }; view(c: unknown, o: unknown, pic: { w: number; h: number }, box: { w: number; h: number }): View | undefined } }).KCrop;

test("cleanCrop keeps the rectangle inside the picture, at least 10%, the angle within 45; 'as it is' comes out as nothing", () => {
  assert.deepEqual(cleanCrop({ x: 0.1, y: 0.2, w: 0.5, h: 0.5 }), { x: 0.1, y: 0.2, w: 0.5, h: 0.5 });
  assert.deepEqual(cleanCrop({ x: 0.9, y: 0, w: 0.5, h: 1 }), { x: 0.5, y: 0, w: 0.5, h: 1 }, "pushed back inside");
  assert.deepEqual(cleanCrop({ w: 0.01, h: 0.01 }), { x: 0, y: 0, w: 0.1, h: 0.1 });
  assert.deepEqual(cleanCrop({ angle: 99 }), { x: 0, y: 0, w: 1, h: 1, angle: 45 });
  assert.deepEqual(cleanCrop({ angle: -3.14159 }), { x: 0, y: 0, w: 1, h: 1, angle: -3.1 });
  for (const none of [undefined, null, 5, "x", {}, { w: 1, h: 1 }, { angle: 0.04 }, { x: NaN, w: "a" }]) assert.equal(cleanCrop(none), undefined, JSON.stringify(none));
});

test("insideRect: no corner of the rectangle leaves the turned picture, and it is as big as it can be", () => {
  for (const [W, H] of [[1920, 1080], [1080, 1920], [640, 640]] as const) for (const angle of [0, 3, -7.5, 20, 45]) for (const aspect of [W / H, 1, 16 / 9, 9 / 16]) {
    const r = insideRect(angle, W, H, aspect);
    const t = (angle * Math.PI) / 180;
    const hw = (r.w * W) / 2, hh = (r.h * H) / 2;
    assert.ok(Math.abs((hw / hh) - aspect) < 0.01 * aspect, "keeps the shape");
    // The corner, turned back by the angle, lies inside the picture (centred coordinates).
    for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      const px = sx * hw * Math.cos(t) + sy * hh * Math.sin(t), py = -sx * hw * Math.sin(t) + sy * hh * Math.cos(t);
      assert.ok(Math.abs(px) <= W / 2 + 0.6 && Math.abs(py) <= H / 2 + 0.6, `${W}x${H} ${angle} ${aspect}`);
    }
    // Biggest: at least one corner touches an edge.
    const touch = [1, -1].some((sy) => Math.abs(Math.abs(hw * Math.cos(t) + sy * hh * Math.sin(t)) - W / 2) < 0.8 || Math.abs(Math.abs(hw * Math.sin(t) + sy * hh * Math.cos(t)) - H / 2) < 0.8);
    assert.ok(touch, `${W}x${H} ${angle} ${aspect} touches an edge`);
  }
  assert.deepEqual(insideRect(0, 1920, 1080, 1), { x: 0.2188, y: 0, w: 0.5625, h: 1 });
});

test("the page's helpers clean and fit the same way as the export's", () => {
  for (const x of [undefined, { x: 0.1, y: 0.2, w: 0.5, h: 0.5 }, { x: 2, w: 0 }, { angle: 12.34 }, { angle: -80, w: 0.3 }, "no", { w: "1" }]) assert.deepEqual(K.clean(x), cleanCrop(x), JSON.stringify(x));
  for (const [a, W, H, asp] of [[0, 1920, 1080, 1], [10, 1280, 720, 16 / 9], [-33, 720, 1280, 0.8]] as const) assert.deepEqual(K.insideRect(a, W, H, asp), insideRect(a, W, H, asp));
});

test("page buttons: the angle slider fits the corners, a shape is the biggest centred one, sides move one at a time", () => {
  const s = K.straighten(undefined, 10, 1920, 1080)!;
  assert.equal(s.angle, 10);
  assert.deepEqual({ x: s.x, y: s.y, w: s.w, h: s.h }, insideRect(10, 1920, 1080, 16 / 9));
  assert.equal(K.straighten(s, 0, 1920, 1080), undefined, "back to the whole picture");
  assert.deepEqual(K.shape(undefined, "1:1", 1920, 1080), { x: 0.2188, y: 0, w: 0.5625, h: 1 });
  assert.equal(K.shape(K.shape(undefined, "1:1", 1920, 1080), "free", 1920, 1080), undefined);
  assert.equal(K.shape({ x: 0, y: 0, w: 0.5, h: 0.5, angle: 5 }, "9:16", 1920, 1080)!.angle, 5, "the angle stays");
  const l = K.setSide(undefined, "l", 20)!;
  assert.deepEqual(K.sides(l), { l: 20, t: 0, r: 0, b: 0 });
  const both = K.setSide(K.setSide(l, "r", 30), "t", 10)!;
  assert.deepEqual(K.sides(both), { l: 20, t: 10, r: 30, b: 0 });
  assert.deepEqual(K.sides(K.setSide(both, "l", 90)), { l: 60, t: 10, r: 30, b: 0 }, "never past 10% from the opposite side");
  assert.equal(K.setSide(l, "l", 0), undefined);
});

test("player view: the cut rectangle lands filling the player, through the angle, the quarter turn and the flips", () => {
  const rot = (p: { x: number; y: number }, deg: number) => { const t = (deg * Math.PI) / 180; return { x: p.x * Math.cos(t) - p.y * Math.sin(t), y: p.x * Math.sin(t) + p.y * Math.cos(t) }; };
  for (const orient of [undefined, { turn: 1 }, { turn: 3, flipH: true }, { turn: 2, flipV: true }, { turn: 0, flipH: true }]) {
    const crop = { x: 0.1, y: 0.2, w: 0.5, h: 0.4, angle: 12 };
    const pic = { w: 640, h: 360 }, box = { w: 800, h: 450 };
    const v = K.view(crop, orient, pic, box)!;
    assert.ok(v);
    const m = /scale\(([\d.]+)\) translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(v.scale)!;
    const k = Number(m[1]), cx = -Number(m[2]), cy = -Number(m[3]);
    const poly = [...v.clip(pic.w, pic.h).matchAll(/(-?[\d.]+)px (-?[\d.]+)px/g)].map((q) => ({ x: Number(q[1]) - pic.w / 2, y: Number(q[2]) - pic.h / 2 }));
    assert.equal(poly.length, 4);
    const quarter = (orient as { turn?: number } | undefined)?.turn ?? 0, side = quarter % 2 === 1, fit = side ? 360 / 640 : 1;
    const out = poly.map((p) => {
      let q = { x: (orient as { flipH?: boolean } | undefined)?.flipH ? -p.x : p.x, y: (orient as { flipV?: boolean } | undefined)?.flipV ? -p.y : p.y };
      q = rot(q, quarter * 90);
      q = { x: q.x * fit, y: q.y * fit };
      q = rot(q, crop.angle);
      return { x: (q.x - cx) * k, y: (q.y - cy) * k };
    });
    const xs = out.map((p) => p.x), ys = out.map((p) => p.y);
    const wantW = crop.w * (side ? 360 * fit : 640), wantH = crop.h * (side ? 640 * fit : 360);
    assert.ok(Math.abs(Math.max(...xs) + Math.min(...xs)) < 0.5 && Math.abs(Math.max(...ys) + Math.min(...ys)) < 0.5, "centred");
    assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - wantW * k) < 0.6 && Math.abs(Math.max(...ys) - Math.min(...ys) - wantH * k) < 0.6, "its size");
    assert.ok(Math.abs(Math.max(Math.max(...xs) * 2 / box.w, Math.max(...ys) * 2 / box.h) - 1) < 0.002, "fits the player on its tight side");
    assert.equal(v.turn, "rotate(12deg)");
  }
  assert.equal(K.view(undefined, undefined, { w: 1, h: 1 }, { w: 1, h: 1 }), undefined);
  assert.equal(K.view({ angle: 5 }, undefined, { w: 640, h: 360 }, { w: 640, h: 360 })!.clip(640, 360), "", "angle only: nothing to clip");
});

test("cropFilter: turn about the middle, then cut at even sizes; checkSegments keeps a clean crop and drops a neutral one", () => {
  assert.equal(cropFilter(undefined), "");
  assert.equal(cropFilter({ x: 0, y: 0, w: 1, h: 1, angle: -2 }), ",rotate=-0.03491:ow=iw:oh=ih:c=black");
  assert.equal(cropFilter({ x: 0.25, y: 0, w: 0.5, h: 1 }), ",crop=trunc(iw*0.5000/2)*2:trunc(ih*1.0000/2)*2:trunc(iw*0.2500/2)*2:trunc(ih*0.0000/2)*2");
  const segs = checkSegments([{ from: 0, to: 2, crop: { x: 0.2, y: 0, w: 5, h: 0.5, angle: 3 } }, { from: 2, to: 4, crop: { w: 1 } }, { from: 4, to: 6 }]);
  assert.deepEqual(segs[0]!.crop, { x: 0, y: 0, w: 1, h: 0.5, angle: 3 });
  assert.equal("crop" in segs[1]!, false);
  assert.equal("crop" in segs[2]!, false);
  const args = cutArgs("in.mp4", "out.mp4", [segs[0]!, segs[2]!], false, undefined, undefined, undefined, undefined, { clips: [], frame: { w: 1280, h: 720, fps: 30 } }).join(" ");
  assert.match(args, /setpts=PTS-STARTPTS,rotate=0\.05236:ow=iw:oh=ih:c=black,crop=trunc\(iw\*1\.0000\/2\)\*2:trunc\(ih\*0\.5000\/2\)\*2:trunc\(iw\*0\.0000\/2\)\*2:trunc\(ih\*0\.0000\/2\)\*2,scale=1280:720/, "turned, cut, then fitted so the pieces join");
});

test("croppedFrame: the cropped picture's own shape, only when every stretch has the same turn and crop and nothing is added", () => {
  const seg = { from: 0, to: 1, crop: { x: 0.2, y: 0, w: 0.5, h: 1 } };
  assert.deepEqual(croppedFrame(1920, 1080, [seg, { ...seg }], 0), { w: 960, h: 1080 });
  assert.deepEqual(croppedFrame(1920, 1080, [{ ...seg, orient: { turn: 1 } }], 0), { w: 540, h: 1920 });
  assert.equal(croppedFrame(1920, 1080, [seg, { from: 1, to: 2 }], 0), undefined);
  assert.equal(croppedFrame(1920, 1080, [seg, { ...seg, crop: { ...seg.crop, x: 0.3 } }], 0), undefined);
  assert.equal(croppedFrame(1920, 1080, [seg], 1), undefined);
  assert.equal(croppedFrame(1920, 1080, [{ ...seg, src: 1 }], 0), undefined);
});

test("video_crop straightens and crops a whole video into a new file and says what it did; junk is refused in words", async () => {
  const seen: Array<{ out: string; segments: unknown }> = [];
  const tools = videoEditTools({ ffmpeg: async () => "ffmpeg", duration: async () => 12, size: async () => ({ w: 1920, h: 1080 }), cut: (async (_f: string, _i: string, out: string, segments: unknown) => { seen.push({ out, segments }); }) as never });
  const tool = tools.find((t) => t.spec.name === "video_crop")!;
  assert.ok(tool);
  const ws = await mkdtemp(join(tmpdir(), "kesher-crop-"));
  try {
    await writeFile(join(ws, "clip.mp4"), "x");
    const text = (r: unknown) => String((r as { output: string }).output);
    assert.match(text(await tool.run({ video: "clip.mp4" }, { workspace: ws } as never)), /Nothing to do/);
    assert.match(text(await tool.run({ video: "clip.mp4", angle: 60 }, { workspace: ws } as never)), /at most 45/);
    assert.match(text(await tool.run({ video: "clip.mp4", ratio: "wide" }, { workspace: ws } as never)), /like 16:9/);
    assert.match(text(await tool.run({ video: "clip.mp4", ratio: "1:1" }, { workspace: ws } as never)), /Wrote shared\/clip-cropped\.mp4: the video is cropped to 56% by 100%/);
    assert.deepEqual(seen[0]!.segments, [{ from: 0, to: 12, crop: { x: 0.2188, y: 0, w: 0.5625, h: 1 } }]);
    const r = await tool.run({ video: "clip.mp4", angle: 5 }, { workspace: ws } as never);
    assert.match(text(r), /straightened by 5 degrees and cropped/);
    assert.deepEqual((seen[1]!.segments as Array<{ crop: C }>)[0]!.crop, { ...insideRect(5, 1920, 1080, 1920 / 1080), angle: 5 });
    await tool.run({ video: "clip.mp4", angle: 5, fill: false }, { workspace: ws } as never);
    assert.deepEqual((seen[2]!.segments as Array<{ crop: C }>)[0]!.crop, { x: 0, y: 0, w: 1, h: 1, angle: 5 }, "fill off keeps every pixel");
    await tool.run({ video: "clip.mp4", left: 10, right: 30, top: 5 }, { workspace: ws } as never);
    assert.deepEqual((seen[3]!.segments as Array<{ crop: C }>)[0]!.crop, { x: 0.1, y: 0.05, w: 0.6, h: 0.95 });
  } finally { await rm(ws, { recursive: true, force: true }); }
});

test("a real FFmpeg run: a straightened and cropped clip comes out in the cropped picture's own size", { skip: !hasFfmpeg() }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-crop-"));
  try {
    execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=10:duration=1", join(dir, "in.mp4")]);
    const crop = { ...insideRect(8, 320, 180, 1), angle: 8 };
    await cutVideo("ffmpeg", join(dir, "in.mp4"), join(dir, "out.mp4"), checkSegments([{ from: 0, to: 1, crop }]));
    const o = await probeMedia("ffmpeg", join(dir, "out.mp4"));
    const want = croppedFrame(320, 180, checkSegments([{ from: 0, to: 1, crop }]), 0)!;
    assert.deepEqual({ w: o.w, h: o.h }, want);
    assert.ok(o.w < o.h * 1.05 && o.w > o.h * 0.9, "a square-ish picture");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

function hasFfmpeg(): boolean {
  try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; }
}

test("dragCrop: the box moves and its sides and corners resize, always inside the picture and at least 10%; the page copy agrees", () => {
  const start: C = { x: 0.2, y: 0.2, w: 0.4, h: 0.4, angle: 5 };
  assert.deepEqual(dragCrop(start, "move", 0.1, -0.1), { x: 0.3, y: 0.1, w: 0.4, h: 0.4, angle: 5 });
  assert.deepEqual(dragCrop(start, "move", 5, 5), { x: 0.6, y: 0.6, w: 0.4, h: 0.4, angle: 5 }, "stops at the edge");
  assert.deepEqual(dragCrop(start, "e", 0.1, 9), { x: 0.2, y: 0.2, w: 0.5, h: 0.4, angle: 5 }, "a side moves only its own way");
  assert.deepEqual(dragCrop(start, "nw", 0.1, 0.1), { x: 0.3, y: 0.3, w: 0.3, h: 0.3, angle: 5 });
  assert.deepEqual(dragCrop(start, "se", -9, -9), { x: 0.2, y: 0.2, w: 0.1, h: 0.1, angle: 5 }, "never under 10%");
  assert.deepEqual(dragCrop(undefined, "w", -1, 0), undefined, "nothing to change on the whole picture");
  assert.equal(dragCrop(start, "move", NaN, 0)?.x, 0.2);
  for (const h of ["move", "n", "e", "s", "w", "ne", "nw", "se", "sw"]) for (const [dx, dy] of [[0.07, -0.13], [-3, 2], [0, 0]]) {
    assert.deepEqual(K.drag(start, h, dx, dy), dragCrop(start, h, dx, dy), `${h} ${dx} ${dy}`);
    assert.deepEqual(K.drag(undefined, h, dx, dy), dragCrop(undefined, h, dx, dy));
  }
});

test("frameDelta turns a screen drag back by the angle and divides by the picture's size", () => {
  assert.deepEqual(K.frameDelta(100, 50, 0, 400, 200), { dx: 0.25, dy: 0.25 });
  const q = K.frameDelta(0, 100, 90, 100, 100);
  assert.ok(Math.abs(q.dx - 1) < 1e-9 && Math.abs(q.dy) < 1e-9, "a drag down on a picture turned 90 degrees is across in its own frame");
  assert.deepEqual(K.frameDelta(10, 10, 0, 0, 0), { dx: 0, dy: 0 });
});
