import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGE_PICTURE_LIMIT, pageRenderSize, renderScript } from "./pdf-pages.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const sizes: [number, number, number][] = [
  [612, 792, 720],
  [612, 792, 1600],
  [100, 10_000, 720],
  [10_000, 100, 720],
  [595.32, 841.92, 720.9],
  [1, 1e9, 1],
  [0, 792, 720],
  [612, 0, 720],
  [612, 792, 0],
  [-1, 792, 720],
];

const scripts: [number, number[] | null, number][] = [
  [1, [1], 720],
  [40, null, 1600],
  [0, null, 0],
  [2.9, [3, 1, 2], 100.7],
  [5, [], 720],
  [5, [0, -2, 1.5], 720],
  [-3, [1, 2], -5],
];

const cases = [
  { name: "limit", value: PAGE_PICTURE_LIMIT },
  ...sizes.map(([w, h, width]) => ({ name: "size", args: [w, h, width], value: pageRenderSize(w, h, width) ?? null })),
  ...scripts.map(([max, only, width]) => ({ name: "script", args: [max, only, width], value: renderScript(max, only ?? undefined, width) })),
];

test("pdf-pages answers are the recorded ones", () => {
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("pdf_pages", cases);
  assert.deepEqual(
    readGolden("pdf_pages").map((c: unknown) => JSON.stringify(c)),
    cases.map((c) => JSON.stringify(c)),
  );
});
