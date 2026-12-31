import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { LIQUIFY_IMAGE_NOTE, liquifyImage, liquifyImageTool, MAX_STROKES } from "./image-liquify-tools.js";
import type { ImageToolIo } from "./image-tools.js";
import { sharpCodec } from "./texture-tools.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const ID = "01234567-89ab-cdef-0123-456789abcdef";

async function cases() {
  const tool = liquifyImageTool({} as never, { load: async () => ({}) as never });
  const out: unknown[] = [{ kind: "spec", note: LIQUIFY_IMAGE_NOTE, max: MAX_STROKES, risk: tool.risk, spec: tool.spec }];
  const png = await sharp({ create: { width: 9, height: 6, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } } }).png().toBuffer();
  const huge = Buffer.from(png);
  huge.writeUInt32BE(5000, 16);
  huge.writeUInt32BE(5000, 20);
  const s = { mode: "bloat", x: 2, y: 3, radius: 4 };
  const push = { ...s, mode: "push", toX: 5, toY: null };
  const one = (change: Record<string, unknown>) => [{ strokes: [{ ...s, ...change }] }] as [Record<string, unknown>];
  const inputs: Array<[Record<string, unknown>, string?]> = [
    [{}], [{ strokes: [] }], [{ strokes: Array.from({ length: 21 }, () => s) }], [{ strokes: [null] }], one({ mode: "melt" }), one({ x: "a" }), one({ radius: 0 }), one({ radius: 201 }), one({ toX: "a" }),
    one({ mode: "push" }), one({ mode: "push", toX: 1 }), one({ strength: 2 }), one({ strength: "x" }), [{ strokes: [s] }], [{ strokes: [s], image: "none" }], [{ strokes: [s], image: "big" }],
    [{ strokes: [s], image: ID }, "huge"], [{ strokes: [s], image: ID }, "junk"], [{ strokes: [{ ...s, x: -1 }], image: ID }],
    [{ strokes: [s, push, { ...s, strength: 0, repeat: "3", toX: 1 }, { ...s, repeat: "many", strength: "1" }], image: `[Attached: ${ID}]` }], [{ strokes: [s], image: ID }, "file"], [{ strokes: [s], image: ID }, "fails"],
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
    const r = await liquifyImage(input, io, { MAX_RADIUS: 200, MODES: ["push", "bloat", "pucker", "twirl"], liquifyStrokes: (d, _w, _h, strokes) => {
      calls.push(["liquify", strokes]);
      if (how === "fails") throw new Error("the module stopped");
      d[0] = 255 - d[0]!;
      return strokes.filter((x) => (x.x as number) >= 0).length;
    } }, sharpCodec);
    // What a picture that cannot be read says is sharp's own text.
    out.push({ kind: "run", how: how ?? null, input, data: data.toString("base64"), output: how === "junk" ? r.output.split(":")[0] : r.output, asset: r.assetIds?.[0] ?? null, calls });
  }
  return out;
}

test("liquify_image matches the golden cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("image_liquify_tools", made);
  assert.deepEqual((readGolden("image_liquify_tools") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
