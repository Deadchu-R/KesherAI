import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { EDIT_OPS, editImage, editImageTool, type ImageToolIo } from "./image-tools.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const ID = "01234567-89ab-cdef-0123-456789abcdef";

async function cases() {
  const png = await sharp({ create: { width: 7, height: 5, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
  const jpeg = await sharp(png).jpeg().toBuffer();
  const tool = editImageTool({} as never, () => undefined);
  const out: unknown[] = [{ kind: "spec", ops: [...EDIT_OPS], risk: tool.risk, spec: tool.spec }];
  const rect = { x: 1, y: 1, width: 3, height: 2 };
  const inputs: Array<[Record<string, unknown>, string?]> = [
    [{}], [{ op: "blur", image: ID }], [{ op: "crop" }], [{ op: "crop", image: "  " }], [{ op: "crop", image: "nothing.png" }], [{ op: "crop", image: "big" }],
    [{ op: "crop", image: `[Attached: ${ID}]`, ...rect }], [{ op: "crop", image: `attached:${ID}`, ...rect }], [{ op: "crop", image: "תמונה.png]", ...rect }],
    [{ op: "crop", image: ID }], [{ op: "crop", image: ID, ...rect, width: 30 }], [{ op: "crop", image: ID, ...rect }, "jpeg"], [{ op: "crop", image: ID, ...rect }, "file"],
    [{ op: "rotate", image: ID, degrees: 90 }], [{ op: "rotate", image: ID, degrees: "-90" }], [{ op: "rotate", image: ID, degrees: 45 }], [{ op: "rotate", image: ID }],
    [{ op: "resize", image: ID, width: 3 }], [{ op: "resize", image: ID, height: "10" }], [{ op: "resize", image: ID, width: 4, height: 4 }], [{ op: "resize", image: ID, width: 4, height: 4, keep: true }],
    [{ op: "resize", image: ID }], [{ op: "resize", image: ID, width: null }], [{ op: "resize", image: ID, width: "x" }],
    [{ op: "inpaint", image: ID }, "nosize"], [{ op: "inpaint", image: ID }], [{ op: "inpaint", image: ID, prompt: "  " }], [{ op: "inpaint", image: ID, prompt: "a cat" }],
    [{ op: "inpaint", image: ID, prompt: "a cat", ...rect }, "noinpaint"], [{ op: "inpaint", image: ID, prompt: " כלב ", ...rect }], [{ op: "inpaint", image: ID, prompt: "p".repeat(1200), ...rect }], [{ op: "inpaint", image: ID, prompt: "x", ...rect }, "fails"],
  ];
  for (const [input, how] of inputs) {
    const calls: unknown[] = [];
    const data = how === "jpeg" ? jpeg : how === "nosize" ? Buffer.from("not a picture") : png;
    const io: ImageToolIo = {
      load: async (ref) => {
        calls.push(["load", ref]);
        if (ref === "big") return { data: new Uint8Array(0), mimeType: "image/png", tooBig: true };
        if (ref !== ID) return undefined;
        return { data, mimeType: how === "jpeg" ? "image/jpeg" : "image/png", ...(how === "file" ? {} : { parent: { id: ID, meta: { version: 2, prompt: "חתול" } } }) };
      },
      save: async (d, mime, meta, model) => {
        const m = await sharp(d).metadata().catch(() => undefined);
        calls.push(["save", mime, meta, model ?? null, m ? [m.format, m.width, m.height] : null]);
        return { id: "new-id" };
      },
      ...(how === "noinpaint" ? {} : { inpaint: async (o) => {
        calls.push(["inpaint", o.prompt, o.width, o.height]);
        if (how === "fails") throw new Error("the model stopped");
        return { data: png, mimeType: "image/png", model: "local:m" };
      } }),
    };
    const r = await editImage(input, io);
    out.push({ kind: "edit", how: how ?? null, input, data: data.toString("base64"), output: r.output, asset: r.assetIds?.[0] ?? null, calls });
  }
  return out;
}

test("edit_image matches the golden cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("image_tools", made);
  assert.deepEqual((readGolden("image_tools") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
