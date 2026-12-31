import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { HEAL_IMAGE_NOTE, healImage, healImageTool, MAX_SPOTS } from "./image-retouch-tools.js";
import type { ImageToolIo } from "./image-tools.js";
import { sharpCodec } from "./texture-tools.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const ID = "01234567-89ab-cdef-0123-456789abcdef";

async function cases() {
  const tool = healImageTool({} as never, { load: async () => ({}) as never });
  const out: unknown[] = [{ kind: "spec", note: HEAL_IMAGE_NOTE, max: MAX_SPOTS, risk: tool.risk, spec: tool.spec }];
  const png = await sharp({ create: { width: 9, height: 6, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } } }).png().toBuffer();
  const huge = Buffer.from(png);
  huge.writeUInt32BE(5000, 16);
  huge.writeUInt32BE(5000, 20);
  const spot = { x: 2, y: 3 };
  const inputs: Array<[Record<string, unknown>, string?]> = [
    [{}], [{ spots: [] }], [{ spots: "1,2" }], [{ spots: Array.from({ length: 41 }, () => spot) }], [{ spots: [null] }], [{ spots: [5] }], [{ spots: [{ x: 1 }] }],
    [{ spots: [{ ...spot, radius: 0.5 }] }], [{ spots: [{ ...spot, radius: 201 }] }], [{ spots: [{ x: "a", y: 1 }] }], [{ spots: [spot] }], [{ spots: [spot], image: "none" }], [{ spots: [spot], image: "big" }],
    [{ spots: [spot], image: ID }, "huge"], [{ spots: [spot], image: ID }, "junk"], [{ spots: [{ x: -1, y: 0 }, { x: 9, y: 0 }], image: ID }], [{ spots: [{ ...spot, radius: 3 }], image: ID }],
    [{ spots: [spot, { x: "4", y: null, radius: null }, { x: 8.5, y: 5.5, radius: 3 }, { x: 0, y: 6 }], image: `[Attached: ${ID}]` }], [{ spots: [spot], image: ID }, "file"], [{ spots: [spot], image: ID }, "fails"],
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
    const r = await healImage(input, io, { MAX_RADIUS: 200, spotHeal: (d, w, _h, x, y, radius) => {
      calls.push(["heal", x, y, radius]);
      if (how === "fails") throw new Error("the module stopped");
      d[(Math.floor(y) * w + Math.floor(x)) * 4] = 255;
      return radius >= 5 ? { dx: 1, dy: 0 } : null;
    } }, sharpCodec);
    // What a picture that cannot be read says is sharp's own text.
    out.push({ kind: "run", how: how ?? null, input, data: data.toString("base64"), output: how === "junk" ? r.output.split(":")[0] : r.output, asset: r.assetIds?.[0] ?? null, calls });
  }
  return out;
}

test("heal_image matches the golden cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("image_retouch_tools", made);
  assert.deepEqual((readGolden("image_retouch_tools") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
