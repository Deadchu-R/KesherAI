import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { EFFECT_IMAGE_NOTE, MAX_EFFECTS, effectImage, effectImageTool, type EffectsApi } from "./image-effect-tools.js";
import type { ConversationDeps } from "./conversation-deps.js";
import type { ImageToolIo } from "./image-tools.js";
import type { PixelCodec } from "./texture-tools.js";
// @ts-expect-error plain browser JS, no types
import * as effects from "../../../plugins/image-editor/ui/effects.js";

const api = effects as EffectsApi;
const assetId = "00000000-0000-0000-0000-000000000001";
const resultId = "new-picture";
const width = 5;
const height = 5;
const rgba = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => {
  const pixel = Math.floor(i / 4);
  return i % 4 === 3 ? [255, 128, 0][pixel % 3]! : (pixel * 41 + i % 4 * 23) % 256;
});

async function run(input: Record<string, unknown>, mode: string) {
  const calls: unknown[] = [];
  const data = Uint8Array.of(1);
  const parent = { id: assetId, meta: { version: 2, prompt: "ציור בדיקה" } };
  const io: ImageToolIo = {
    async load(ref, workspace) {
      calls.push(["load", ref, workspace ?? null]);
      if (ref !== assetId && ref !== "איור.png") return undefined;
      return { data, mimeType: "image/png", ...(ref === assetId ? { parent } : {}), tooBig: mode === "file-limit" };
    },
    async save(bytes, mime, meta) {
      calls.push(["save", [...bytes], mime, meta]);
      return { id: resultId };
    },
  };
  const codec: PixelCodec = {
    async decode(bytes) {
      calls.push(["decode", [...bytes]]);
      if (mode === "decode-missing") return undefined;
      if (mode === "decode-error") throw new Error("בדיקה");
      return { data: rgba.slice(), width: mode === "pixel-limit" ? 4097 : width, height: mode === "pixel-limit" ? 4096 : height };
    },
    async encode(bytes, w, h) {
      calls.push(["encode", w, h, [...bytes]]);
      return mode === "encode-missing" ? undefined : Uint8Array.of(2);
    },
  };
  const tool = effectImageTool({
    assets: {
      get: async (ref: string) => {
        const loaded = await io.load(ref);
        return loaded && { data: loaded.data, asset: { ...parent, kind: "image", mimeType: loaded.mimeType } };
      },
      save: (bytes: Uint8Array, mime: string, options: { meta: Record<string, unknown> }) => io.save(bytes, mime, options.meta),
    },
  } as unknown as ConversationDeps, { load: async () => { calls.push(["module"]); return api; }, codec });
  const result = mode === "tool"
    ? await tool.run(input, {} as Parameters<typeof tool.run>[1])
    : await effectImage(input, io, api, codec, "test-folder");
  return { result, calls };
}

test("image effect tools identity", async () => {
  const { risk, spec } = effectImageTool({} as ConversationDeps, { load: async () => api });
  const cases: unknown[] = [
    { op: "note", expected: EFFECT_IMAGE_NOTE },
    { op: "max", expected: MAX_EFFECTS },
    { op: "tool", expected: { risk, spec } },
  ];
  const vignette = { kind: "vignette", amount: 100, size: 20 };
  const neutral = { kind: "grain", amount: 0 };
  const runs: Array<[string, unknown, string?]> = [
    ["normal", [vignette, neutral, { kind: "bogus" }]],
    ["normal", [vignette, neutral]],
    ["normal", []],
    ["normal", [neutral]],
    ["normal", [vignette], "missing"],
    ["normal", Array.from({ length: MAX_EFFECTS + 1 }, () => vignette)],
    ["normal", "גרעיניות"],
    ["normal", [null]],
    ["normal", [{ kind: "חידוד" }]],
    ["normal", [vignette], ""],
    ["normal", [vignette], " [Attached: איור.png] "],
    ["normal", [vignette], "[aTtAcHeD:\u00a0איור.png]"],
    ["normal", [{ kind: "unsharp", radius: "0.25", amount: 499, threshold: 1 }]],
    ["normal", [{ kind: "vignette", amount: -100, feather: 0, roundness: 50 }]],
    ["normal", [{ kind: "grain", amount: 90, seed: 2, size: 2, colour: 70 }]],
    ["normal", [{ kind: "grain", amount: 90, seed: 3, size: 2, colour: 70 }]],
    ["normal", [{ kind: "lensblur", radius: 3 }]],
    ["normal", [{ kind: "tiltshift", radius: 3, band: 10, feather: 25, angle: 35 }]],
    ["normal", [{ kind: "blur", radius: 2 }]],
    ["normal", [{ kind: "blur", radius: 0 }]],
    ["normal", [{ kind: "grain", amount: 60 }, { kind: "blur", radius: 1 }]],
    ["decode-missing", [vignette]],
    ["decode-error", [vignette]],
    ["encode-missing", [vignette]],
    ["file-limit", [vignette]],
    ["pixel-limit", [vignette]],
    ["tool", [vignette]],
    ["tool", []],
    ["tool", [vignette], "איור.png"],
  ];
  for (const [mode, effects, image = assetId] of runs) {
    const input = { image, effects };
    cases.push({ op: "run", mode, input, expected: await run(input, mode) });
  }
  const input = { image: { name: "איור" }, effects: [vignette] };
  cases.push({ op: "run", mode: "normal", input, expected: await run(input, "normal") });

  const lines = cases.map((c) => JSON.stringify(c));
  assert.ok(lines.every((line) => line.length < 2000));
  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    const fixture = new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/image_effect_tools.jsonl", import.meta.url);
    assert.ok(!existsSync(fixture), "the identity fixture already exists");
    writeGolden("image_effect_tools", cases);
  }
  assert.deepEqual(readGolden("image_effect_tools").map((c: unknown) => JSON.stringify(c)), lines);
});
