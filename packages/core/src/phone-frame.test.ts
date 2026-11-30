import { test } from "node:test";
import assert from "node:assert/strict";
import { encodePng } from "./flat-image.js";
import { imageSize } from "./image-ops.js";
import { FRAME_MAX_W, FRAME_MIN_W, PHONE_FRAME_QUALITY, PHONE_FRAME_W, frameWidth, phoneFrame } from "./phone-frame.js";

/** A plain test picture of the given size (a gradient, so the encoders have something to do). */
const picture = (width: number, height: number) => {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([i % 256, (i >> 8) % 256, 128, 255], i * 4);
  return encodePng({ width, height, data });
};

test("frameWidth: the client's width, clamped; 960 for a remote request without one; full size on this computer", () => {
  assert.equal(frameWidth(undefined, false), undefined);
  assert.equal(frameWidth(undefined, true), PHONE_FRAME_W);
  assert.equal(frameWidth("720", false), 720);
  assert.equal(frameWidth("5", true), FRAME_MIN_W);
  assert.equal(frameWidth("99999", true), FRAME_MAX_W);
  assert.equal(frameWidth("12px", true), PHONE_FRAME_W);
  assert.equal(frameWidth("-3", false), undefined);
});

test("phoneFrame: shrinks to fit and writes a smaller JPEG (sharp when installed)", async () => {
  const png = picture(1600, 900);
  const out = await phoneFrame(png, { width: 800 });
  assert.equal(out.mimeType, "image/jpeg");
  assert.deepEqual(imageSize(out.data), { width: 800, height: 450 });
  assert.ok(out.data.length < png.length);
});

test("phoneFrame: never enlarges, and the pure-JS path fits a tall frame by its long side", async () => {
  const none = async () => undefined;
  const small = await phoneFrame(picture(300, 200), { width: 960 }, none);
  assert.equal(small.via, "js");
  assert.deepEqual(imageSize(small.data), { width: 300, height: 200 });
  const tall = await phoneFrame(picture(400, 800), { width: 200 }, none);
  assert.deepEqual(imageSize(tall.data), { width: 100, height: 200 });
});

test("phoneFrame: WebP and the quality go to sharp as asked", async () => {
  const seen: unknown[] = [];
  const fake = (() => ({
    resize: (o: unknown) => {
      seen.push(o);
      return { jpeg: () => ({ toBuffer: async () => new Uint8Array([1]) }), webp: (q: unknown) => { seen.push(q); return { toBuffer: async () => new Uint8Array([2]) }; } };
    },
  })) as never;
  const out = await phoneFrame(new Uint8Array([0]), { width: 640, format: "webp", quality: 150 }, async () => fake);
  assert.equal(out.mimeType, "image/webp");
  assert.deepEqual(seen, [{ width: 640, height: 640, fit: "inside", withoutEnlargement: true }, { quality: 100, effort: 0 }]);
});

test("bytes per frame: a 1920×1080 fixture PNG at the phone width stays a small download", async () => {
  const png = picture(1920, 1080);
  const out = await phoneFrame(png, { width: PHONE_FRAME_W, format: "jpeg", quality: PHONE_FRAME_QUALITY });
  assert.equal(out.mimeType, "image/jpeg");
  assert.deepEqual(imageSize(out.data), { width: 960, height: 540 });
  // What one poll carries over a phone's connection, a few times a second (S5): ~60 KB through sharp, ~165 KB
  // through the pure-JS fallback — both far under a full-size frame (a full frame fails this on either path).
  assert.ok(out.data.length < 192 * 1024, `one frame is ${out.data.length} bytes`);
  // And clearly smaller than the same frame sent at full width.
  const full = await phoneFrame(png, { width: 1920, format: "jpeg", quality: PHONE_FRAME_QUALITY });
  assert.ok(out.data.length * 2 < full.data.length, `${out.data.length} vs ${full.data.length} bytes`);
});
