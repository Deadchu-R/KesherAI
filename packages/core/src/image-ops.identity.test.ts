import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { checkRect, cropImage, imageSize, rectMaskPng, resizeImage, rotateImage, versionMeta } from "./image-ops.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const b64 = (d: Uint8Array) => Buffer.from(d).toString("base64");
const said = (f: () => unknown): unknown => { try { return { ok: f() ?? null }; } catch (e) { return { error: (e as Error).message }; } };
/** Size and raw RGBA of a picture file: what both sides are compared by (encoded bytes may differ). */
const pixels = async (d: Uint8Array) => {
  const { data, info } = await sharp(d).toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, rgba: b64(data) };
};
const picture = (width: number, height: number) => sharp(Buffer.from(Array.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 37) % 256))), { raw: { width, height, channels: 4 } }).png().toBuffer();

async function cases() {
  const out: unknown[] = [];
  const png = await picture(7, 5);
  const jpeg = await sharp(png).jpeg().toBuffer();
  const webp = await sharp(png).webp().toBuffer();
  const gif = Buffer.from("47494638396103000200", "hex");
  const files = [png, jpeg, webp, Buffer.concat([gif, Buffer.from([0])]), gif, png.subarray(0, 24), png.subarray(0, 25), jpeg.subarray(0, 12), Buffer.from([0xff, 0xd8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0, 0, 0, 0, 0, 0]), Buffer.from("שלום, זו לא תמונה"), Buffer.alloc(0)];
  for (const f of files) out.push({ kind: "size", file: b64(f), out: imageSize(f) ?? null });
  for (const meta of [undefined, {}, { version: 3, prompt: "חתול" }, { version: "3", prompt: 5 }, { prompt: "", version: 1.5 }]) out.push({ kind: "meta", meta: meta ?? null, out: versionMeta({ id: "a1", meta }, "crop") });
  const whole = { x: 0, y: 0, width: 7, height: 5 };
  for (const r of [whole, {}, { ...whole, x: -1 }, { ...whole, width: 0 }, { ...whole, height: 1.5 }, { ...whole, x: "0" }, { ...whole, x: 1 }, { ...whole, y: 1 }, { x: 6, y: 4, width: 1, height: 1 }]) {
    for (const size of [undefined, { width: 7, height: 5 }]) out.push({ kind: "rect", rect: r, size: size ?? null, out: said(() => checkRect(r, size)) });
  }
  for (const [w, h] of [[7, 5], [10, 3], [3, 10], [100, 1]] as const) {
    const file = await picture(w, h);
    for (const o of [{ width: 3 }, { height: 2 }, { width: 4, height: 4 }, { width: 4, height: 4, keep: true }, { width: 200 }, {}, { width: 0 }, { width: 8193 }, { height: 1.5 }]) {
      try {
        const r = await resizeImage(file, o);
        const m = await sharp(r!.data).metadata();
        out.push({ kind: "resize", file: b64(file), o, out: { width: m.width, height: m.height } });
      } catch (e) {
        out.push({ kind: "resize", file: b64(file), o, out: { error: (e as Error).message } });
      }
    }
  }
  for (const rect of [whole, { x: 1, y: 2, width: 3, height: 2 }, { x: 6, y: 4, width: 1, height: 1 }]) out.push({ kind: "crop", file: b64(png), rect, out: await pixels((await cropImage(png, rect))!) });
  for (const degrees of [90, 180, 270, -90]) out.push({ kind: "rotate", file: b64(png), degrees, out: await pixels((await rotateImage(png, degrees))!) });
  for (const degrees of [0, 45, 360]) out.push({ kind: "rotate", file: b64(png), degrees, out: { error: await rotateImage(png, degrees).then(() => "", (e: Error) => e.message) } });
  for (const [w, h, rect] of [[7, 5, { x: 1, y: 1, width: 3, height: 2 }], [4, 4, { x: 3, y: 3, width: 9, height: 9 }], [4, 3, { x: 0, y: 0, width: 4, height: 3 }], [3, 3, { x: 5, y: 0, width: 1, height: 1 }]] as const) out.push({ kind: "mask", width: w, height: h, rect, out: await pixels(rectMaskPng(w, h, rect)) });
  return out;
}

test("image operations match the golden cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("image_ops", made);
  assert.deepEqual((readGolden("image_ops") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
