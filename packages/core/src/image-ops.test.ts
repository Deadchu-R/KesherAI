import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRect, cropImage, imageSize, rectMaskPng, rotateImage, versionMeta, type SharpLoader } from "./image-ops.js";

const pngSignature = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const pngHeader = Uint8Array.of(
  ...pngSignature,
  0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, // IHDR length and type
  0, 0, 0, 3, 0, 0, 0, 2, // Width and height
  8, 0, 0, 0, 0, // 8-bit grayscale, default methods, no interlace
);

test("imageSize reads dimensions from a PNG header", () => {
  assert.deepEqual(imageSize(pngHeader), { width: 3, height: 2 });
});

test("imageSize skips a JPEG comment to read the frame dimensions", () => {
  const jpeg = Uint8Array.of(
    0xff, 0xd8, // Start of image
    0xff, 0xfe, 0, 3, 0x41, // Single-byte comment
    0xff, 0xc0, 0, 11, 8, // Baseline frame, length and precision
    0, 4, 0, 5, // Height and width
    1, 1, 0x11, 0, // One component with 1x1 sampling and table 0
  );
  assert.deepEqual(imageSize(jpeg), { width: 5, height: 4 });
});

test("imageSize returns undefined for garbage and empty input", () => {
  assert.equal(imageSize(Buffer.alloc(32, 0x61)), undefined);
  assert.equal(imageSize(new Uint8Array()), undefined);
});

const rect = { x: 1, y: 1, width: 2, height: 1 };
const size = { width: 3, height: 2 };

test("checkRect accepts a rectangle that reaches the image edges", () => {
  assert.deepEqual(checkRect(rect, size), rect);
});

test("checkRect rejects negative and non-number coordinates", () => {
  assert.throws(() => checkRect({ ...rect, x: -1 }, size), /whole pixel numbers/);
  assert.throws(() => checkRect({ ...rect, y: "1" }, size), /whole pixel numbers/);
});

test("checkRect rejects rectangles that extend past either image edge", () => {
  assert.throws(() => checkRect({ ...rect, width: 3 }, size), /outside the picture/);
  assert.throws(() => checkRect({ ...rect, height: 2 }, size), /outside the picture/);
});

test("versionMeta carries forward the prompt and records the parent and operation", () => {
  const parent = { id: "source", meta: { prompt: "A small tree", version: 2 } };
  assert.deepEqual(versionMeta(parent, "crop"), {
    prompt: "A small tree",
    parent: "source",
    version: 3,
    op: "crop",
  });
  assert.deepEqual(parent.meta, { prompt: "A small tree", version: 2 });
});

test("rectMaskPng writes a PNG with the requested dimensions", () => {
  const mask = rectMaskPng(5, 4, rect);
  assert.deepEqual(mask.subarray(0, pngSignature.length), pngSignature);
  assert.deepEqual(imageSize(mask), { width: 5, height: 4 });
});

const unavailableSharp: SharpLoader = async () => undefined;

test("cropImage returns undefined when Sharp is unavailable", async () => {
  assert.equal(await cropImage(pngHeader, rect, unavailableSharp), undefined);
});

test("rotateImage returns undefined when Sharp is unavailable", async () => {
  assert.equal(await rotateImage(pngHeader, 90, unavailableSharp), undefined);
});
