import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import * as editor from "../../../plugins/image-editor/ui/refine.js";
import { FIXTURES, readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import type { ConversationDeps } from "./conversation-deps.js";
import { MAX_BRUSH_POINTS, MAX_REFINE_PIXELS, REFINE_EDGE_NOTE, parseBrush, refineEdge, refineEdgeTool, type RefineApi } from "./image-refine-tools.js";
import type { ImageToolIo } from "./image-tools.js";
import type { PixelCodec } from "./texture-tools.js";

const width = 8, height = 4;
const asset = "00000000-0000-0000-0000-000000000000";
const api: RefineApi = editor;

function image(mode: string): Uint8ClampedArray {
  return Uint8ClampedArray.from(Array.from({ length: width * height }, (_, i) => {
    const x = i % width;
    const rgb = x < 4 ? [220, 180, 90] : [35, 75, 120];
    const alpha = mode === "solid" ? 255 : mode === "clear" ? 0 : [255, 255, 224, 166, 106, 46, 0, 0][x]!;
    return [...rgb, alpha];
  }).flat());
}

function codec(mode: string, calls: unknown[]): PixelCodec {
  return {
    decode: async () => {
      calls.push(["decode"]);
      if (mode === "no-decode") return undefined;
      if (mode === "decode-error") throw new Error("תמונה פגומה");
      return { data: image(mode), width: mode === "decoded-big" ? 4000 : width, height: mode === "decoded-big" ? 4000 : height };
    },
    encode: async (data, w, h) => {
      calls.push(["encode", w, h, [...data]]);
      return mode === "no-encode" ? undefined : new Uint8Array([1]);
    },
  };
}

test("image_refine_tools Rust identity", async () => {
  const cases: unknown[] = [{
    kind: "constants", result: { MAX_BRUSH_POINTS, REFINE_EDGE_NOTE, MAX_REFINE_PIXELS },
  }];
  const brushes = [
    null, false, "מברשת", [], {}, { points: [] }, { points: "נקודה" }, { points: [[1]] },
    { points: [["נקודה", 1]] }, { points: [[1, 1]], size: 5000 }, { points: [[1, 1]], hardness: 3 },
    { points: [[1, 1]], size: null }, { points: [[1, 1]] },
    { points: [["0x10", null], [true, [2]]], size: "800", hardness: false },
  ];
  for (const input of brushes) cases.push({ kind: "brush", input, result: parseBrush(input) });
  for (const count of [MAX_BRUSH_POINTS, MAX_BRUSH_POINTS + 1]) {
    const result = parseBrush({ points: Array.from({ length: count }, () => [1, 2]) });
    cases.push({ kind: "brush-limit", count, result: typeof result === "string" ? result : result.points.length });
  }

  const modes: Array<[string, Record<string, unknown>]> = [
    ["parent", { image: "[aTTACHED:\uFEFF cutout]", radius: 10, detail: 1, contrast: 0.5 }],
    ["default", { image: "cutout", shift: -0.6 }],
    ["default", { image: "cutout", shift: 0.6, decontaminate: false }],
    ["default", { image: "cutout", radius: "0x2", contrast: null, decontaminate: "false" }],
    ["solid", { image: "cutout" }], ["clear", { image: "cutout" }],
    ["default", {}], ["default", { image: " חסר " }], ["default", { image: { wrong: true } }],
    ["default", { image: "cutout", radius: 999 }], ["default", { image: "cutout", shift: "א" }],
    ["default", { image: "cutout", contrast: [] }], ["default", { image: "cutout", detail: {} }],
    ["too-big", { image: "cutout" }], ["header-big", { image: "cutout" }], ["decoded-big", { image: "cutout" }],
    ["no-decode", { image: "cutout" }], ["decode-error", { image: "cutout" }], ["no-encode", { image: "cutout" }],
    ["default", { image: "cutout", brush: { points: [[4, 0]], size: 3, hardness: 1 }, detail: 1 }],
    ["default", { image: "cutout", brush: { points: [[2.5, 1], [6, 2], [2.5, 1]], size: 4, hardness: 0.2 } }],
    ["default", { image: "cutout", brush: { points: [[900, 900]] } }],
    ["no-brush", { image: "cutout", brush: { points: [[1, 1]] } }],
    ...brushes.slice(5, 11).map((brush): [string, Record<string, unknown>] => ["default", { image: "cutout", brush }]),
  ];
  for (const [mode, input] of modes) {
    const calls: unknown[] = [];
    const io: ImageToolIo = {
      load: async (ref, workspace) => {
        calls.push(["load", ref, workspace]);
        if (ref !== "cutout") return undefined;
        const data = new Uint8Array(25);
        if (mode === "header-big") {
          data.set([0x89, 0x50, 0x4e, 0x47]);
          const header = new DataView(data.buffer);
          header.setUint32(16, 4000);
          header.setUint32(20, 4000);
        }
        return {
          data, mimeType: "image/png", tooBig: mode === "too-big",
          ...(mode === "parent" ? { parent: { id: "cutout", meta: { prompt: "ציור", version: 3 } } } : {}),
        };
      },
      save: async (_data, mime, meta) => { calls.push(["save", mime, meta]); return { id: "new-cutout" }; },
    };
    const engine = mode === "no-brush" ? { MAX_RADIUS: editor.MAX_RADIUS, refineEdge: editor.refineEdge } : api;
    const result = await refineEdge(input, io, engine, codec(mode, calls), "sample-workspace");
    cases.push({ kind: "refine", mode, input, result, calls });
  }

  const calls: unknown[] = [];
  const deps = {
    assets: {
      get: async (ref: string) => {
        calls.push(["get", ref]);
        return { data: new Uint8Array(), asset: { id: ref, kind: "image", mimeType: "image/png" } };
      },
      save: async (_data: Uint8Array, mime: string, options: unknown) => {
        calls.push(["save", mime, options]);
        return { id: "new-cutout" };
      },
    },
  } as unknown as ConversationDeps;
  const tool = refineEdgeTool(deps, { load: async () => { calls.push(["editor"]); return api; }, codec: codec("default", calls) });
  cases.push({ kind: "tool-spec", result: { risk: tool.risk, spec: tool.spec } });
  const result = await tool.run({ image: asset }, { workspace: "sample-workspace" } as Parameters<typeof tool.run>[1]);
  cases.push({ kind: "tool-run", input: { image: asset }, result, calls });

  assert.ok(cases.every((entry) => JSON.stringify(entry).length <= 2000));
  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    assert.ok(!existsSync(join(FIXTURES, "image_refine_tools.jsonl")), "The golden fixture already exists");
    writeGolden("image_refine_tools", cases);
  }
  assert.deepEqual(readGolden("image_refine_tools").map((entry: unknown) => JSON.stringify(entry)), cases.map((entry) => JSON.stringify(entry)));
});
