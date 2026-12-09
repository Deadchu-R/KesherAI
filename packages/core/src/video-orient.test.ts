import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanOrient, isSideways, orientedFrame, orientFilter } from "./video-orient.js";
import { checkSegments, cutArgs } from "./video-cut.js";
import { videoEditTools } from "./video-edit-tools.js";
// @ts-expect-error plain browser script, it sets globalThis.KOrient
import "../../../plugins/video-editor/ui/orient.js";

type O = { turn: number; flipH?: boolean; flipV?: boolean };
const K = (globalThis as unknown as { KOrient: { clean(x: unknown): O | undefined; turnBy(o: O | undefined, d: number): O | undefined; flip(o: O | undefined, a: string): O | undefined; css(o: unknown, w: number, h: number): string; sideways(o: unknown): boolean } }).KOrient;

test("cleanOrient: quarter turns or degrees, flips, junk and 'as it is' all come out safe", () => {
  assert.deepEqual(cleanOrient({ turn: 1 }), { turn: 1 });
  assert.deepEqual(cleanOrient({ turn: 90 }), { turn: 1 });
  assert.deepEqual(cleanOrient({ turn: -90 }), { turn: 3 });
  assert.deepEqual(cleanOrient({ turn: 450, flipH: true }), { turn: 1, flipH: true });
  assert.deepEqual(cleanOrient({ flipV: true }), { turn: 0, flipV: true });
  for (const none of [undefined, null, 5, "x", {}, { turn: 0 }, { turn: 360 }, { turn: NaN }, { flipH: "yes" }]) assert.equal(cleanOrient(none), undefined, JSON.stringify(none));
  assert.equal(isSideways({ turn: 3 }), true);
  assert.equal(isSideways({ turn: 2 }), false);
  assert.equal(isSideways(undefined), false);
});

test("the page's helpers clean the same way as the export's", () => {
  for (const x of [undefined, { turn: 1 }, { turn: 90 }, { turn: -90, flipH: true }, { turn: 7, flipV: true, flipH: true }, { turn: 180 }, { turn: 2.5 }, "no", { flipH: 1 }]) assert.deepEqual(K.clean(x), cleanOrient(x), JSON.stringify(x));
});

test("page buttons: turning four times is back to untouched, flipping twice too", () => {
  let o: O | undefined;
  for (let i = 0; i < 3; i++) o = K.turnBy(o, 1);
  assert.deepEqual(o, { turn: 3 });
  assert.equal(K.turnBy(o, 1), undefined);
  assert.deepEqual(K.turnBy(undefined, -1), { turn: 3 });
  const f = K.flip(undefined, "h");
  assert.deepEqual(f, { turn: 0, flipH: true });
  assert.equal(K.flip(f, "h"), undefined);
  assert.deepEqual(K.flip(f, "v"), { turn: 0, flipH: true, flipV: true });
});

test("player transform: flips first, then the turn; a clip on its side shrinks to fit", () => {
  assert.equal(K.css(undefined, 640, 360), "");
  assert.equal(K.css({ turn: 2 }, 640, 360), "rotate(180deg)");
  assert.equal(K.css({ turn: 0, flipH: true }, 640, 360), "scale(-1, 1)");
  assert.equal(K.css({ turn: 1, flipH: true }, 640, 360), "scale(0.5625) rotate(90deg) scale(-1, 1)");
  assert.equal(K.css({ turn: 1 }, 0, 0), "rotate(90deg)");
});

test("orientFilter: the flip, then the turn", () => {
  assert.equal(orientFilter(undefined), "");
  assert.equal(orientFilter({ turn: 1 }), ",transpose=1");
  assert.equal(orientFilter({ turn: 3 }), ",transpose=2");
  assert.equal(orientFilter({ turn: 2 }), ",hflip,vflip");
  assert.equal(orientFilter({ turn: 1, flipH: true, flipV: true }), ",hflip,vflip,transpose=1");
});

test("checkSegments keeps a clean orient and drops a neutral one; the export applies it before the fit", () => {
  const segs = checkSegments([{ from: 0, to: 2, orient: { turn: 90, flipH: true } }, { from: 2, to: 4, orient: { turn: 4 } }, { from: 4, to: 6 }]);
  assert.deepEqual(segs[0]!.orient, { turn: 1, flipH: true });
  assert.equal("orient" in segs[1]!, false);
  assert.equal("orient" in segs[2]!, false);
  const args = cutArgs("in.mp4", "out.mp4", segs, false, undefined, undefined, undefined, undefined, { clips: [], frame: { w: 1280, h: 720, fps: 30 } }).join(" ");
  assert.match(args, /setpts=PTS-STARTPTS,hflip,transpose=1,scale=1280:720/, "turned, then fitted into the frame so the pieces join");
  assert.doesNotMatch(args.split(";")[1] ?? "", /transpose/);
});

test("video_orient turns a whole video into a new file and says what it did; junk is refused in words", async () => {
  const seen: Array<{ out: string; segments: unknown }> = [];
  const tools = videoEditTools({ ffmpeg: async () => "ffmpeg", duration: async () => 12, cut: (async (_f: string, _i: string, out: string, segments: unknown) => { seen.push({ out, segments }); }) as never });
  const tool = tools.find((t) => t.spec.name === "video_orient")!;
  assert.ok(tool);
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const ws = await mkdtemp(join(tmpdir(), "kesher-orient-"));
  try {
    await writeFile(join(ws, "clip.mp4"), "x");
    const text = (r: unknown) => String((r as { output: string }).output);
    assert.match(text(await tool.run({ video: "clip.mp4" }, { workspace: ws } as never)), /Nothing to do/);
    assert.match(text(await tool.run({ video: "clip.mp4", turn: 45 }, { workspace: ws } as never)), /90, 180 or 270/);
    const r = await tool.run({ video: "clip.mp4", turn: 90, flip_h: true }, { workspace: ws } as never);
    assert.match(text(r), /Wrote shared\/clip-turned\.mp4: the video is mirrored left and right, turned 90 degrees clockwise/);
    assert.deepEqual(seen[0]!.segments, [{ from: 0, to: 12, orient: { turn: 1, flipH: true } }]);
  } finally { await rm(ws, { recursive: true, force: true }); }
});

test("orientedFrame swaps the frame only when every stretch of the opened video is on its side and nothing is added", () => {
  const side = { from: 0, to: 1, orient: { turn: 1 } };
  assert.deepEqual(orientedFrame(1920, 1080, [side, { ...side, orient: { turn: 3, flipH: true } }], 0), { w: 1080, h: 1920 });
  assert.deepEqual(orientedFrame(1920, 1080, [side, { from: 1, to: 2 }], 0), { w: 1920, h: 1080 });
  assert.deepEqual(orientedFrame(1920, 1080, [{ ...side, orient: { turn: 2 } }], 0), { w: 1920, h: 1080 });
  assert.deepEqual(orientedFrame(1920, 1080, [side], 1), { w: 1920, h: 1080 });
  assert.deepEqual(orientedFrame(1920, 1080, [{ ...side, src: 1 }], 0), { w: 1920, h: 1080 });
});
