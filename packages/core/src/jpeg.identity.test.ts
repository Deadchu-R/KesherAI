import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { encodeJpeg, JPEG_TABLES } from "./jpeg.js";

function patternedPixels(width: number, height: number): number[] {
  let seed = 177;
  return Array.from({ length: width * height * 4 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 24;
  });
}

test("jpeg identity", () => {
  const gradient = patternedPixels(11, 9);
  const images = [
    { name: "default black", width: 1, height: 1, data: [0, 0, 0, 255] },
    { name: "transparent black", width: 1, height: 1, data: [0, 0, 0, 0] },
    { name: "white", width: 1, height: 1, data: [255, 255, 255, 255], quality: 72 },
    { name: "quality rounds up at a half", width: 2, height: 1, data: [255, 0, 0, 255, 0, 0, 255, 0], quality: 49.5 },
    { name: "below minimum quality", width: 1, height: 2, data: [255, 0, 0, 0, 0, 255, 0, 255], quality: -20 },
    { name: "above maximum quality", width: 11, height: 9, data: gradient, quality: 120 },
    { name: "fractional scale and repeated edges", width: 11, height: 9, data: gradient, quality: 37 },
    { name: "exact block at high quality", width: 8, height: 8, data: patternedPixels(8, 8), quality: 99 },
    { name: "zigzag zero runs", width: 8, height: 8, data: Array.from({ length: 64 }, (_, i) => {
      const level = ((i % 8 + Math.floor(i / 8)) % 2) * 255;
      return [level, level, level, 255];
    }).flat(), quality: 100 },
    { name: "empty image", width: 0, height: 0, data: [] },
    { name: "incomplete pixels", width: 2, height: 1, data: [255, 0, 0, 255, 0] },
  ];
  const cases = [
    { name: "standard tables", in: null, out: JPEG_TABLES },
    ...images.map(({ name, ...input }) => ({
      name,
      in: input,
      out: encodeJpeg({ width: input.width, height: input.height, data: Buffer.from(input.data) }, input.quality).toString("hex"),
    })),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("jpeg", cases);
  assert.deepEqual(readGolden("jpeg").map((entry) => JSON.stringify(entry)), cases.map((entry) => JSON.stringify(entry)));
});
