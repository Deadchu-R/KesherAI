import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { PRESETS, presetById, planExport, cleanPresetIds, customPreset, cleanCustomPresets, presetFileName, withQuality, makeZip, crc32, mimeOf } from "../../../plugins/image-editor/ui/export-presets.js";

test("planExport: cover cuts the overflow from the middle, to the exact size", () => {
  const p = planExport(4000, 3000, presetById("square-1080"));
  assert.deepEqual([p.w, p.h, p.sx, p.sy, p.sw, p.sh], [1080, 1080, 500, 0, 3000, 3000]);
  const t = planExport(1000, 3000, presetById("story-1080x1920")); // a tall picture to a taller file: cut the height
  assert.equal(t.sw, 1000);
  assert.ok(Math.abs(t.sw / t.sh - 1080 / 1920) < 0.002);
  assert.ok(t.sy > 0 && t.sy + t.sh <= 3000);
});

test("planExport: contain pads and centres, max never enlarges", () => {
  const c = planExport(2000, 1000, presetById("icon-512"));
  assert.deepEqual([c.w, c.h, c.dw, c.dh, c.dx, c.dy, c.pad], [512, 512, 512, 256, 0, 128, true]);
  assert.equal(planExport(500, 500, presetById("icon-512")).pad, false);
  const m = planExport(4000, 2000, presetById("web-1600"));
  assert.deepEqual([m.w, m.h], [1600, 800]);
  const small = planExport(300, 200, presetById("web-1600"));
  assert.deepEqual([small.w, small.h], [300, 200]);
  assert.throws(() => planExport(0, 10, presetById("web-1600")));
});

test("every preset has a unique id, a known format and a plan inside the file", () => {
  assert.equal(new Set(PRESETS.map((p: { id: string }) => p.id)).size, PRESETS.length);
  for (const p of PRESETS) {
    assert.ok(["png", "jpg", "webp"].includes(p.format) && mimeOf(p.format).startsWith("image/"));
    assert.ok(p.he && p.en);
    for (const [w, h] of [[4000, 3000], [300, 900], [64, 64]]) {
      const a = planExport(w, h, p);
      assert.ok(a.dx >= 0 && a.dy >= 0 && a.dx + a.dw <= a.w && a.dy + a.dh <= a.h, p.id);
      assert.ok(a.sx >= 0 && a.sy >= 0 && a.sx + a.sw <= w && a.sy + a.sh <= h, p.id);
    }
  }
});

test("cleanPresetIds and presetFileName are strict", () => {
  assert.deepEqual(cleanPresetIds(["square-1080", "nope", "web-1600", "square-1080", 7]), ["web-1600", "square-1080"]);
  assert.deepEqual(cleanPresetIds("web-1600"), []);
  assert.equal(presetFileName("holiday.PNG", presetById("square-1080")), "holiday-square-1080.jpg");
  assert.equal(presetFileName("../../etc/x y", presetById("favicon-64")), "etc-x-y-favicon-64.png");
  assert.equal(presetFileName("חופשה", presetById("favicon-64")), "חופשה-favicon-64.png");
  assert.equal(presetFileName("", presetById("favicon-64")), "picture-favicon-64.png");
});

test("makeZip writes a ZIP that reads back (crc, sizes, names)", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const a = new Uint8Array([1, 2, 3, 4, 5]), b = new TextEncoder().encode("hello");
  const z = Buffer.from(makeZip([{ name: "a.bin", data: a }, { name: "ב.txt", data: b }]));
  assert.equal(z.readUInt32LE(0), 0x04034b50);
  const end = z.length - 22;
  assert.equal(z.readUInt32LE(end), 0x06054b50);
  assert.equal(z.readUInt16LE(end + 10), 2);
  let p = z.readUInt32LE(end + 16);
  const seen: string[] = [];
  for (let i = 0; i < 2; i++) {
    assert.equal(z.readUInt32LE(p), 0x02014b50);
    const crc = z.readUInt32LE(p + 16), size = z.readUInt32LE(p + 24), nl = z.readUInt16LE(p + 28), off = z.readUInt32LE(p + 42);
    seen.push(z.subarray(p + 46, p + 46 + nl).toString("utf8"));
    const ln = z.readUInt16LE(off + 26), data = z.subarray(off + 30 + ln, off + 30 + ln + size);
    assert.equal(crc32(new Uint8Array(data)), crc);
    p += 46 + nl;
  }
  assert.deepEqual(seen, ["a.bin", "ב.txt"]);
});

import { exportImage, exportImageTool, type ExportApi } from "./image-export-tools.js";
// @ts-expect-error plain browser JS, no types
import * as XP from "../../../plugins/image-editor/ui/export-presets.js";

test("export_image tool: lists presets, writes each size as a new picture, checks input", async () => {
  const api = XP as ExportApi;
  const saved: Array<{ mime: string; meta: Record<string, unknown> }> = [];
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0d, 0, 0, 0x0f, 0xa0, 0, 0, 0x0b, 0xb8, 0, 0, 0, 0]); // 4000 x 3000
  let n = 0;
  const io = {
    load: async (ref: string) => (ref === "a1" ? { data: png, mimeType: "image/png", parent: { id: "a1", meta: { version: 1 } } } : undefined),
    save: async (_d: Uint8Array, mime: string, meta: Record<string, unknown>) => { saved.push({ mime, meta }); return { id: `n${++n}` }; },
  };
  const seen: string[] = [];
  const render = async (_b: Uint8Array, plan: { w: number; h: number }, p: { id: string }, bg: string) => { seen.push(`${p.id}:${plan.w}x${plan.h}:${bg}`); return new Uint8Array(3); };
  const r = await exportImage({ image: "a1", presets: ["square-1080", "icon-512", "bogus"], background: "#112233" }, io as never, api, render);
  assert.deepEqual(r.assetIds, ["n1", "n2"]);
  assert.deepEqual(seen, ["square-1080:1080x1080:#112233", "icon-512:512x512:#112233"]);
  assert.deepEqual(saved.map((s) => s.mime), ["image/jpeg", "image/png"]);
  assert.equal(saved[0]!.meta.preset, "square-1080");
  assert.equal(saved[0]!.meta.version, 2);
  assert.match(r.output, /Exported 2 size/);
  const out = async (i: Record<string, unknown>) => (await exportImage({ image: "a1", ...i }, io as never, api, render)).output;
  assert.match(await out({ presets: [] }), /Available: .*square-1080/);
  assert.match(await out({ presets: ["bogus"] }), /No known preset/);
  assert.match(await out({ presets: ["web-1600"], background: "red" }), /colour like/);
  assert.match((await exportImage({ image: "zz", presets: ["web-1600"] }, io as never, api, render)).output, /No picture/);
  assert.match((await exportImage({ image: "a1", presets: ["web-1600"] }, io as never, api, async () => undefined)).output, /sharp/);
  assert.equal(typeof exportImageTool, "function");
});

test("customPreset clamps every value and names the file by what it is", () => {
  assert.deepEqual(customPreset({ w: 1200, h: 800, fit: "contain", format: "webp", quality: 70 }), { id: "custom-1200x800-contain-webp", he: "מותאם, 1200x800", en: "Custom, 1200x800", w: 1200, h: 800, fit: "contain", format: "webp", quality: 70 });
  const sq = customPreset({ w: "300" });
  assert.deepEqual([sq.w, sq.h, sq.fit, sq.format, sq.quality], [300, 300, "cover", "jpg", 90]);
  assert.equal(customPreset({ w: 0 }), undefined);
  assert.equal(customPreset({ w: -5 }), undefined);
  assert.equal(customPreset({ w: "abc" }), undefined);
  assert.equal(customPreset(null), undefined);
  const big = customPreset({ w: 99999, h: 99999 });
  assert.ok(big.w <= 8192 && big.w * big.h <= 36e6);
  assert.equal(customPreset({ w: 100, format: "png", quality: 5 }).quality, 100);
  assert.equal(customPreset({ w: 100, quality: 500 }).quality, 100);
  assert.equal(customPreset({ w: 100, quality: 0 }).quality, 1);
  const mx = customPreset({ w: 800, h: 10, fit: "max" });
  assert.equal(mx.id, "custom-800-max-jpg");
  assert.equal(planExport(4000, 2000, mx).w, 800);
  assert.equal(presetFileName("a.png", mx), "a-custom-800-max-jpg.jpg");
  const cv = planExport(4000, 3000, customPreset({ w: 500, h: 500 }));
  assert.deepEqual([cv.w, cv.h, cv.sx, cv.sw], [500, 500, 500, 3000]);
});

test("cleanCustomPresets drops duplicates and junk and respects the room", () => {
  assert.equal(cleanCustomPresets([{ w: 10 }, { w: 10 }, { w: 0 }, 5, { w: 20 }]).length, 2);
  assert.equal(cleanCustomPresets([{ w: 1 }, { w: 2 }, { w: 3 }, { w: 4 }, { w: 5 }]).length, 4);
  assert.equal(cleanCustomPresets([{ w: 1 }, { w: 2 }, { w: 3 }], 11).length, 1);
  assert.equal(cleanCustomPresets([{ w: 1 }], 12).length, 0);
  assert.deepEqual(cleanCustomPresets("x"), []);
});

test("export_image tool: custom sizes alone, or with presets, within the 12 in all", async () => {
  const api = XP as ExportApi;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0d, 0, 0, 0x0f, 0xa0, 0, 0, 0x0b, 0xb8, 0, 0, 0, 0]); // 4000 x 3000
  let n = 0;
  const io = { load: async () => ({ data: png, mimeType: "image/png" }), save: async () => ({ id: `c${++n}` }) };
  const seen: string[] = [];
  const render = async (_b: Uint8Array, plan: { w: number; h: number }, p: { id: string }) => { seen.push(`${p.id}:${plan.w}x${plan.h}`); return new Uint8Array(2); };
  const r = await exportImage({ image: "a", custom: [{ w: 640, h: 480, format: "webp" }, { w: 300, fit: "max" }, { w: 0 }] }, io as never, api, render);
  assert.deepEqual(seen, ["custom-640x480-cover-webp:640x480", "custom-300-max-jpg:300x225"]);
  assert.deepEqual(r.assetIds, ["c1", "c2"]);
  seen.length = 0;
  await exportImage({ image: "a", presets: ["web-1600"], custom: [{ w: 10 }] }, io as never, api, render);
  assert.equal(seen.length, 2);
  assert.match((await exportImage({ image: "a", custom: [{ w: 0 }] }, io as never, api, render)).output, /Available/);
});

test("withQuality: a lossy size takes its own quality (1-100); PNG and non-numbers leave the preset as it is", () => {
  const web = presetById("web-1600"), icon = presetById("icon-512");
  assert.equal(web.quality, 85);
  assert.equal(withQuality(web, 60).quality, 60);
  assert.equal(withQuality(web, "72.4").quality, 72);
  assert.equal(withQuality(web, 500).quality, 100);
  assert.equal(withQuality(web, 0).quality, 1);
  assert.equal(web.quality, 85, "the list of presets is never changed");
  for (const none of ["", null, undefined, "x", NaN]) assert.equal(withQuality(web, none), web);
  assert.equal(withQuality(web, 85), web, "the same quality gives the same preset");
  assert.equal(withQuality(icon, 10), icon, "PNG has no quality");
  assert.equal(withQuality(undefined, 10), undefined);
});

test("export_image tool: qualities gives a size its own quality and ignores junk", async () => {
  const api = XP as ExportApi;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0d, 0, 0, 0x0f, 0xa0, 0, 0, 0x0b, 0xb8, 0, 0, 0, 0]);
  let n = 0;
  const io = { load: async () => ({ data: png, mimeType: "image/png", parent: { id: "a1", meta: { version: 1 } } }), save: async () => ({ id: `n${++n}` }) };
  const seen: string[] = [];
  const render = async (_b: Uint8Array, _plan: unknown, p: { id: string; quality: number }) => { seen.push(`${p.id}:${p.quality}`); return new Uint8Array(3); };
  await exportImage({ image: "a1", presets: ["web-1600", "square-1080", "icon-512"], qualities: { "web-1600": 55, "icon-512": 5, "square-1080": "high", __proto__: 1 } }, io as never, api, render as never);
  assert.deepEqual(seen, ["web-1600:55", "square-1080:90", "icon-512:100"]);
  seen.length = 0;
  await exportImage({ image: "a1", presets: ["web-1600"], qualities: "all 10" }, io as never, api, render as never);
  assert.deepEqual(seen, ["web-1600:85"]);
});
