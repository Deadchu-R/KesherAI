import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { makeDesignThumb, THUMB_QUALITY } from "./design-thumbs.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** A picture of 3 x 3 flat blocks, so both scalers give the same colours away from the edges. */
const picture = (width: number, height: number) => sharp(Buffer.from(Array.from({ length: width * height * 3 }, (_, i) => {
  const at = Math.floor(i / 3), x = Math.floor(((at % width) * 3) / width), y = Math.floor((Math.floor(at / width) * 3) / height);
  return [x * 100, y * 100, (x + y) * 60][i % 3]!;
})), { raw: { width, height, channels: 3 } }).png().toBuffer();

/** RGB at the middles of a 4 x 4 grid. */
async function sample(d: Buffer) {
  const { data, info } = await sharp(d).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at: number[] = [];
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
    const p = (Math.floor(((j + 0.5) * info.height) / 4) * info.width + Math.floor(((i + 0.5) * info.width) / 4)) * 3;
    at.push(data[p]!, data[p + 1]!, data[p + 2]!);
  }
  return { width: info.width, height: info.height, at };
}

async function cases() {
  const out: unknown[] = [{ kind: "quality", out: THUMB_QUALITY }];
  for (const [w, h] of [[240, 150], [240, 750], [600, 150], [195, 422], [100, 100], [20, 400], [400, 40]] as const) {
    const png = await picture(w, h);
    for (const vp of ["desktop", "phone"] as const) out.push({ kind: "thumb", vp, file: png.toString("base64"), out: await sample((await makeDesignThumb(png, vp))!) });
  }
  return out;
}

test("design thumbnails match the golden cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("design_thumbs", made);
  assert.deepEqual((readGolden("design_thumbs") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
