import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { STYLE_IMAGE_NOTE, styleImage, styleImageTool } from "./image-style-tools.js";
import type { ImageToolIo } from "./image-tools.js";
import { sharpCodec } from "./texture-tools.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const ID = "01234567-89ab-cdef-0123-456789abcdef";

async function cases() {
  const tool = styleImageTool({} as never, { load: async () => ({}) as never });
  const out: unknown[] = [{ kind: "spec", note: STYLE_IMAGE_NOTE, risk: tool.risk, spec: tool.spec }];
  const png = await sharp({ create: { width: 9, height: 6, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } } }).png().toBuffer();
  const huge = Buffer.from(png);
  huge.writeUInt32BE(5000, 16);
  huge.writeUInt32BE(5000, 20);
  const shadow = { distance: 10, color: "#000000" };
  const inputs: Array<[Record<string, unknown>, string?]> = [
    [{}], [{ shadow: "on" }], [{ shadow: null, glow: 0 }], [{ other: {} }], [{ shadow }], [{ shadow, image: "none" }], [{ shadow, image: "big" }],
    [{ shadow, image: ID }, "huge"], [{ shadow, image: ID }, "junk"], [{ shadow, image: ID }], [{ bevel: { on: false, size: 3 }, glow: ["x"], stroke: {}, inner: {}, overlay: {}, shadow, image: `[Attached: ${ID}]` }],
    [{ glow: {}, image: ID }, "file"], [{ glow: {}, image: ID }, "fails"],
  ];
  for (const [input, how] of inputs) {
    const calls: unknown[] = [];
    const data = how === "huge" ? huge : how === "junk" ? Buffer.from("junk") : png;
    const io: ImageToolIo = {
      load: async (ref) => (ref === "big" ? { data: new Uint8Array(0), mimeType: "image/png", tooBig: true } : ref === ID ? { data, mimeType: "image/png", ...(how === "file" ? {} : { parent: { id: ID } }) } : undefined),
      save: async (d, mime, meta) => {
        const px = await sharpCodec.decode(d);
        calls.push(["save", mime, meta, [px!.width, px!.height, ...px!.data]]);
        return { id: "new-id" };
      },
    };
    const r = await styleImage(input, io, { cleanStyles: (raw) => {
      calls.push(["clean", raw]);
      return Object.keys(raw as object).length ? (raw as Record<string, unknown>) : undefined;
    }, renderStyles: (d, w, h, styles) => {
      calls.push(["render", w, h, styles]);
      if (how === "fails") throw new Error("the module stopped");
      return { data: new Uint8ClampedArray((w + 2) * (h + 2) * 4).fill(d[0]!), width: w + 2, height: h + 2, margin: 1 };
    } }, sharpCodec);
    // What a picture that cannot be read says is sharp's own text.
    out.push({ kind: "run", how: how ?? null, input, data: data.toString("base64"), output: how === "junk" ? r.output.split(":")[0] : r.output, asset: r.assetIds?.[0] ?? null, calls });
  }
  return out;
}

test("style_image matches the golden cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("image_style_tools", made);
  assert.deepEqual((readGolden("image_style_tools") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
