import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSegments, cropKeysFilter, cutVideo } from "./video-cut.js";
import { rippleDelete } from "./video-timeline.js";
// @ts-expect-error plain browser script, it sets globalThis.KCrop
import "../../../plugins/video-editor/ui/crop.js";

const KCrop = (globalThis as unknown as { KCrop: { windowed: (c: unknown, z: number, x: number, y: number) => { x: number; y: number; w: number; h: number } | undefined } }).KCrop;

test("crop keys: kept in range, dropped when they change nothing, and cut with their clip", () => {
  const [a, b] = checkSegments([{ from: 0, to: 4, kz: [{ t: 0, v: 0.1 }, { t: 2, v: 1 }], kx: [{ t: 0, v: 9 }] }, { from: 4, to: 6, kz: [{ t: 0, v: 1 }] }]);
  assert.deepEqual([a!.kz![0]!.v, a!.kx![0]!.v], [0.25, 0.375]);
  assert.equal(b!.kz, undefined);
  const cut = rippleDelete([{ from: 0, to: 10, kz: [{ t: 0, v: 1 }, { t: 10, v: 0.5 }] }], 0, 5).clips[0] as { kz: Array<{ v: number }> };
  assert.deepEqual(cut.kz.map((k) => k.v), [0.75, 0.5]);
});

test("crop keys: the page's window stays inside the picture, also inside a fixed crop", () => {
  assert.equal(KCrop.windowed(undefined, 1, 0.3, 0), undefined);
  assert.deepEqual(KCrop.windowed(undefined, 0.5, 9, -9), { windowed: true, x: 0.5, y: 0, w: 0.5, h: 0.5 });
  assert.deepEqual(KCrop.windowed({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, 0.5, 0, 0), { windowed: true, x: 0.625, y: 0.625, w: 0.25, h: 0.25 });
});

test("crop keys: the export pans across the picture (real FFmpeg, when installed)", async (t) => {
  try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { return t.skip("no ffmpeg"); }
  assert.equal(cropKeysFilter({}, { w: 64, h: 64, fps: 10 }, 0), "");
  const dir = mkdtempSync(join(tmpdir(), "kesher-cropkeys-"));
  try {
    const src = join(dir, "in.mp4"), out = join(dir, "out.mp4");
    // Left half black, right half white.
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=64x64:r=10:d=2,drawbox=x=32:y=0:w=32:h=64:color=white:t=fill", "-pix_fmt", "yuv420p", src]);
    await cutVideo("ffmpeg", src, out, checkSegments([{ from: 0, to: 2, kz: [{ t: 0, v: 0.5 }], kx: [{ t: 0, v: -0.25, ease: "hold" }, { t: 1, v: 0.25 }] }]));
    const luma = (at: number) => {
      const px = execFileSync("ffmpeg", ["-loglevel", "error", "-ss", String(at), "-i", out, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-"]);
      return px.reduce((s, v) => s + v, 0) / px.length;
    };
    assert.ok(luma(0.3) < 40, "the window starts on the black half");
    assert.ok(luma(1.5) > 215, "then on the white half");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
