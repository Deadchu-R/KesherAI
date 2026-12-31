import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import type { ImageToolIo } from "./image-tools.js";
import { MAX_TEXTURE_PIXELS, makeSeamlessTile, packOrm, sharpCodec, sobelNormalMap, TEXTURE_DENOISE_NOTE, textureDenoise, textureDenoiseTool, type TextureApi } from "./texture-tools.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const ID = "01234567-89ab-cdef-0123-456789abcdef";
const MAPS = ["albedo", "normal", "roughness", "height", "ao", "packed"];
const noise = (w: number, h: number, seed: number) => new Uint8ClampedArray(Array.from({ length: w * h * 4 }, (_, i) => ((i + 1) * seed * 7919 + (i >> 2) * 131) % 256));

async function cases() {
  const tool = textureDenoiseTool({} as never, { load: async () => ({}) as never });
  const out: unknown[] = [{ kind: "spec", note: TEXTURE_DENOISE_NOTE, max: MAX_TEXTURE_PIXELS, risk: tool.risk, spec: tool.spec }];
  for (const [w, h] of [[1, 1], [1, 4], [2, 2], [5, 3], [8, 8], [9, 7]] as const) {
    const a = noise(w, h, 3), b = noise(w, h, 5), c = noise(w, h, 11);
    out.push({ kind: "tile", w, h, data: [...a], out: [...makeSeamlessTile(a, w, h)] });
    for (const strength of [1, 0, 3.7, -2]) out.push({ kind: "sobel", w, h, data: [...a], strength, out: [...sobelNormalMap(a, w, h, strength)] });
    for (const maps of [[a, b, c], [null, b, null], [null, null, null]]) out.push({ kind: "orm", w, h, maps: maps.map((m) => (m ? [...m] : null)), out: [...packOrm(maps[0] ?? undefined, maps[1] ?? undefined, maps[2] ?? undefined, w, h)] });
  }
  const png = await sharp({ create: { width: 3, height: 20, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } } }).png().toBuffer();
  // A header that claims 5000 x 5000: refused before anything is decoded.
  const huge = Buffer.from(png);
  huge.writeUInt32BE(5000, 16);
  huge.writeUInt32BE(5000, 20);
  const inputs: Array<[Record<string, unknown>, string?]> = [
    [{}], [{ map: "colour", image: ID }], [{ amount: -1, image: ID }], [{ amount: 201 }], [{ amount: "x" }], [{ amount: null }], [{ image: "" }], [{ image: "none" }], [{ image: "big" }],
    [{ image: ID }, "huge"], [{ image: `[Attached: ${ID}]` }], [{ image: ID, map: "normal", amount: "50", tileable: false }, "file"], [{ image: ID, map: null }, "fails"],
  ];
  for (const [input, how] of inputs) {
    const calls: unknown[] = [];
    const data = how === "huge" ? huge : png;
    const io: ImageToolIo = {
      load: async (ref) => (ref === "big" ? { data: new Uint8Array(0), mimeType: "image/png", tooBig: true } : ref === ID ? { data, mimeType: "image/png", ...(how === "file" ? {} : { parent: { id: ID } }) } : undefined),
      save: async (d, mime, meta) => {
        const px = await sharpCodec.decode(d);
        calls.push(["save", mime, meta, px ? [px.width, px.height, ...px.data.slice(0, 8)] : null]);
        return { id: "new-id" };
      },
    };
    const api: TextureApi = {
      TEXTURE_MAPS: MAPS,
      textureDenoiseBand: (d, w, _h, amount, y0, y1, opt) => {
        calls.push(["band", amount, y0, y1, opt?.map, opt?.tileable]);
        if (how === "fails") throw new Error("the module stopped");
        return new Uint8ClampedArray(d.slice(y0 * w * 4, y1 * w * 4).map((v) => 255 - v));
      },
    };
    const r = await textureDenoise(input, io, api, sharpCodec);
    out.push({ kind: "denoise", how: how ?? null, input, data: data.toString("base64"), output: r.output, asset: r.assetIds?.[0] ?? null, calls });
  }
  return out;
}

test("texture tools match the golden cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("texture_tools", made);
  assert.deepEqual((readGolden("texture_tools") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
