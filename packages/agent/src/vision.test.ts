import { test } from "node:test";
import assert from "node:assert/strict";
import { HISTORY_IMAGE_CAP, VISION_LONG_SIDE, VISION_LONG_SIDE_HIGH, capHistoryImages, fitForVision, fitVisionSize, visionLongSide, type VisionPipeline, type VisionSharp } from "./vision.js";

test("vision: a large picture shrinks to 1568 px on its long side (2576 for detail), keeping its shape", () => {
  assert.equal(VISION_LONG_SIDE, 1568);
  assert.equal(VISION_LONG_SIDE_HIGH, 2576);
  assert.deepEqual(fitVisionSize(3136, 1764), { width: 1568, height: 882, scaled: true });
  assert.deepEqual(fitVisionSize(1000, 4000), { width: 392, height: 1568, scaled: true });
  assert.deepEqual(fitVisionSize(5152, 2898, visionLongSide("high")), { width: 2576, height: 1449, scaled: true });
  assert.deepEqual(fitVisionSize(1568, 900), { width: 1568, height: 900, scaled: false });
  assert.deepEqual(fitVisionSize(0, Number.NaN), { width: 1, height: 1, scaled: false });
  assert.equal(visionLongSide("standard"), 1568);
});

test("vision: the history keeps pictures up to the 25 MiB cap, dropping the oldest first", () => {
  assert.equal(HISTORY_IMAGE_CAP, 25 * 1024 * 1024);
  const pic = (n: number) => ({ images: [{ mimeType: "image/png", data: "x".repeat(n) }] });
  const msgs: Array<{ images?: Array<{ mimeType: string; data: string }> }> = [pic(10), {}, pic(10), pic(10)];
  assert.equal(capHistoryImages(msgs, 25), 1);
  assert.deepEqual(msgs.map((m) => Boolean(m.images)), [false, false, true, true]);
  // The newest pictures always stay, even over the cap.
  const big = [pic(5), pic(100)];
  assert.equal(capHistoryImages(big, 10), 1);
  assert.deepEqual(big.map((m) => Boolean(m.images)), [false, true]);
});

/** A fake `sharp` that records the pipeline steps. */
function fakeSharp(width: number, height: number, steps: string[]): VisionSharp {
  const p: VisionPipeline = {
    metadata: async () => ({ width, height }),
    rotate: () => (steps.push("rotate"), p),
    extract: (o) => (steps.push(`extract ${o.left},${o.top} ${o.width}x${o.height}`), p),
    resize: (o) => (steps.push(`resize ${o.width}x${o.height} ${o.kernel}`), p),
    png: () => (steps.push("png"), p),
    jpeg: () => (steps.push("jpeg"), p),
    toBuffer: async () => new Uint8Array([1, 2, 3]),
  };
  return () => p;
}

test("vision: a zoom crops the full-size original and resizes it with Lanczos", async () => {
  const steps: string[] = [];
  const out = await fitForVision(new Uint8Array([9]), "image/png", { rect: { x: 100, y: 50, width: 3200, height: 1600 } }, async () => fakeSharp(6000, 4000, steps));
  assert.deepEqual(steps, ["rotate", "extract 100,50 3200x1600", "resize 1568x784 lanczos3", "png"]);
  assert.deepEqual([out?.original, out?.width, out?.height, out?.image.mimeType], [{ width: 6000, height: 4000 }, 1568, 784, "image/png"]);
  await assert.rejects(fitForVision(new Uint8Array([9]), "image/png", { rect: { x: 5900, y: 0, width: 200, height: 10 } }, async () => fakeSharp(6000, 4000, [])), /outside the picture/);
});

test("vision: a small picture goes as it is; without sharp the caller falls back", async () => {
  const steps: string[] = [];
  const out = await fitForVision(new Uint8Array([7, 7]), "image/jpeg", {}, async () => fakeSharp(800, 600, steps));
  assert.deepEqual(steps, []);
  assert.equal(out?.image.data, Buffer.from([7, 7]).toString("base64"));
  assert.equal(await fitForVision(new Uint8Array([1]), "image/png", {}, async () => undefined), undefined);
});
