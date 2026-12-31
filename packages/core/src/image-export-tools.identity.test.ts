import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { EXPORT_IMAGE_NOTE, exportImage, exportImageTool, sharpRenderer, type ExportApi, type ExportPreset } from "./image-export-tools.js";
import type { ImageToolIo } from "./image-tools.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const ID = "01234567-89ab-cdef-0123-456789abcdef";
const preset = (id: string, w: number, h: number, format: string): ExportPreset => ({ id, en: `The ${id}`, w, h, fit: "contain", format, quality: 90 });
const PRESETS = [preset("sq", 8, 8, "png"), preset("wide", 12, 6, "jpg"), preset("web", 6, 6, "webp")];
/** A made-up module: the cut is the whole picture less a column, placed one pixel in. */
const api: ExportApi = {
  PRESETS,
  MAX_PRESETS: 12,
  cleanPresetIds: (ids) => (ids as unknown[]).filter((i): i is string => PRESETS.some((p) => p.id === i)),
  cleanCustomPresets: (list, room) => (Array.isArray(list) ? list.map((_, i) => preset(`own-${(room ?? 0) + i}`, 5, 4, "png")) : []),
  presetById: (id) => PRESETS.find((p) => p.id === id),
  withQuality: (p, quality) => (typeof quality === "number" ? { ...p, quality } : p),
  planExport: (w, h, p) => ({ w: p.w, h: p.h, sx: 1, sy: 0, sw: w - 1, sh: h, dx: 1, dy: 1, dw: p.w - 2, dh: p.h - 2, pad: true }),
  presetFileName: (base, p) => `${base}@${p.id}.${p.format}`,
  mimeOf: (f) => `image/${f === "jpg" ? "jpeg" : f}`,
};

async function cases() {
  const tool = exportImageTool({} as never, { load: async () => api });
  const out: unknown[] = [{ kind: "spec", note: EXPORT_IMAGE_NOTE, risk: tool.risk, spec: tool.spec }];
  const png = await sharp({ create: { width: 9, height: 6, channels: 4, background: { r: 10, g: 200, b: 30, alpha: 1 } } }).png().toBuffer();
  const huge = Buffer.from(png);
  huge.writeUInt32BE(9000, 16);
  huge.writeUInt32BE(9000, 20);
  const presets = ["sq"];
  const inputs: Array<[Record<string, unknown>, string?]> = [
    [{}], [{ presets: "sq" }], [{ presets: ["none", 5] }], [{ presets, background: "red" }], [{ presets, background: null }], [{ presets }], [{ presets, image: "none" }], [{ presets, image: "big" }],
    [{ presets, image: ID }, "junk"], [{ presets, image: ID }, "huge"], [{ presets: ["sq", "wide", "web", "zz"], image: ID, qualities: { wide: 70, sq: "x" }, background: "#FF8000" }],
    [{ custom: [{}, {}], image: `[Attached: ${ID}]` }, "file"], [{ presets, custom: [{}], image: "a/b\\ציור.png" }, "file"], [{ presets, image: ID }, "fails"],
  ];
  for (const [input, how] of inputs) {
    const calls: unknown[] = [];
    let n = 0;
    const data = how === "huge" ? huge : how === "junk" ? Buffer.from("junk") : png;
    const io: ImageToolIo = {
      load: async (ref) => (ref === "big" ? { data: new Uint8Array(0), mimeType: "image/png", tooBig: true } : ref === ID || ref.endsWith(".png") ? { data, mimeType: "image/png", ...(how === "file" ? {} : { parent: { id: ID } }) } : undefined),
      save: async (d, mime, meta) => {
        const { data: px, info } = await sharp(d).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        // Lossless output only: the pixels of a JPEG or WebP may differ between the encoders.
        calls.push(["save", mime, meta, [info.width, info.height, ...(mime === "image/png" ? px : [])]]);
        return { id: `new-${++n}` };
      },
    };
    const r = await exportImage(input, io, api, how === "fails" ? async () => { throw new Error("the encoder stopped"); } : sharpRenderer);
    out.push({ kind: "run", how: how ?? null, input, data: data.toString("base64"), output: r.output, assets: r.assetIds ?? [], calls });
  }
  return out;
}

test("export_image matches the golden cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("image_export_tools", made);
  assert.deepEqual((readGolden("image_export_tools") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
