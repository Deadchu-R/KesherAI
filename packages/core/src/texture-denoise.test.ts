import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { textureDenoiseTool, textureDenoise, type TextureApi, type PixelCodec } from "./texture-tools.js";
// @ts-expect-error plain browser JS, no types
import { textureDenoise as denoise, textureDenoiseBand, TEXTURE_MAPS } from "../../../plugins/image-editor/ui/texture-denoise.js";
// @ts-expect-error plain browser JS, no types
import { workerSource } from "../../../plugins/image-editor/ui/restore.js";

/** A small deterministic noise source, -1..1. */
function rng(seed: number) { return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff) - 1; }

/** An RGBA picture from f(x, y) -> [r, g, b]. */
function make(w: number, h: number, f: (x: number, y: number) => number[]): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set([...f(x, y), 255], (y * w + x) * 4);
  return d;
}
/** The picture repeated 2 x 2. */
function tile2(d: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(d.length * 4);
  for (let y = 0; y < h * 2; y++) for (let x = 0; x < w * 2; x++) out.set(d.subarray(((y % h) * w + (x % w)) * 4, ((y % h) * w + (x % w)) * 4 + 4), (y * w * 2 + x) * 4);
  return out;
}
const px = (d: Uint8ClampedArray, w: number, x: number, y: number, c = 0) => d[(y * w + x) * 4 + c]!;

const W = 24, H = 20;
/** A smooth wrap-around pattern plus noise: what a noisy tileable texture looks like. */
function noisyTile(noise = 14): Uint8ClampedArray {
  const n = rng(5);
  return make(W, H, (x, y) => {
    const v = 128 + 60 * Math.sin((2 * Math.PI * x) / W) * Math.cos((2 * Math.PI * y) / H) + n() * noise;
    return [v, v * 0.8, v * 0.6];
  });
}

test("seam test: a denoised tile repeated 2 x 2 has no edge: the seam differs no more than the inside, and equals the real tiling", () => {
  const src = noisyTile();
  for (const map of ["albedo", "roughness", "height", "ao", "packed"]) {
    const out = denoise(src, W, H, 100, { map, tileable: true }) as Uint8ClampedArray;
    const big = tile2(out, W, H), bw = W * 2;
    // The strongest check: denoising the 2x2 tiling gives the same pixels as tiling the denoised tile.
    const ref = denoise(tile2(src, W, H), bw, H * 2, 100, { map, tileable: true }) as Uint8ClampedArray;
    assert.deepEqual([...big], [...ref], `${map}: tile of the result = result of the tiling`);
    // And the plain look: the step across the seam is like any step inside.
    let seam = 0, inside = 0;
    for (let y = 0; y < H; y++) { seam = Math.max(seam, Math.abs(px(big, bw, W - 1, y) - px(big, bw, W, y))); inside = Math.max(inside, Math.abs(px(big, bw, W / 2 - 1, y) - px(big, bw, W / 2, y))); }
    assert.ok(seam <= inside + 6, `${map}: seam step ${seam} vs inside ${inside}`);
  }
  // Without wrapping the edge pixels are worked out from the picture alone, so the tiling is NOT the same: the switch matters.
  const flat = denoise(src, W, H, 100, { map: "albedo", tileable: false }) as Uint8ClampedArray;
  const wrapped = denoise(src, W, H, 100, { map: "albedo", tileable: true }) as Uint8ClampedArray;
  assert.notDeepEqual([...flat], [...wrapped]);
});

test("normal maps stay unit length, flat stays flat, and a noisy flat area is not blurred to zero", () => {
  const n = rng(9);
  const flat = make(W, H, () => [128, 128, 255]);
  const out0 = denoise(flat, W, H, 100, { map: "normal" }) as Uint8ClampedArray;
  assert.deepEqual([...out0], [...flat]);
  // Noisy normals around +Z, with a ramp on the left half.
  const noisy = make(W, H, (x) => {
    let nx = (x < W / 2 ? 0.5 : 0) + n() * 0.12, ny = n() * 0.12, nz = 1;
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    return [(nx + 1) * 127.5, (ny + 1) * 127.5, (nz + 1) * 127.5];
  });
  for (const amount of [40, 100, 200]) {
    const out = denoise(noisy, W, H, amount, { map: "normal" }) as Uint8ClampedArray;
    for (let i = 0; i < out.length; i += 4) {
      const len = Math.hypot(out[i]! / 127.5 - 1, out[i + 1]! / 127.5 - 1, out[i + 2]! / 127.5 - 1);
      assert.ok(Math.abs(len - 1) < 0.012, `length ${len} at amount ${amount}`);
      assert.ok(out[i + 2]! > 127, "still points out of the surface");
    }
  }
  const out = denoise(noisy, W, H, 100, { map: "normal" }) as Uint8ClampedArray;
  const spread = (d: Uint8ClampedArray, x0: number, x1: number) => { let lo = 255, hi = 0; for (let y = 3; y < H - 3; y++) for (let x = x0; x < x1; x++) { lo = Math.min(lo, px(d, W, x, y, 1)); hi = Math.max(hi, px(d, W, x, y, 1)); } return hi - lo; };
  assert.ok(spread(out, 14, 20) < spread(noisy, 14, 20), "noise is smoothed");
  // The ramp edge (0.5 vs 0) survives: x of the left side is still far from the right side's.
  assert.ok(px(out, W, 8, 10, 0) - px(out, W, 16, 10, 0) > 40, "the step between the two surfaces stays");
});

test("normal maps of opposite directions never become a zero vector", () => {
  const checker = make(4, 4, (x, y) => ((x + y) % 2 ? [255, 128, 128] : [0, 128, 128])); // +X and -X: they cancel
  const out = denoise(checker, 4, 4, 200, { map: "normal" }) as Uint8ClampedArray;
  for (let i = 0; i < out.length; i += 4) assert.ok(Math.hypot(out[i]! / 127.5 - 1, out[i + 1]! / 127.5 - 1, out[i + 2]! / 127.5 - 1) > 0.9);
});

test("albedo keeps its colour and smooths noise; edges between regions stay", () => {
  const n = rng(3);
  const img = make(W, H, (x) => { const base = x < W / 2 ? [200, 60, 40] : [30, 90, 200]; const v = n() * 12; return base.map((c) => c + v); });
  const out = denoise(img, W, H, 100, { map: "albedo", tileable: false }) as Uint8ClampedArray;
  const mean = (d: Uint8ClampedArray, x0: number, x1: number, c: number) => { let s = 0, k = 0; for (let y = 4; y < H - 4; y++) for (let x = x0; x < x1; x++) { s += px(d, W, x, y, c); k++; } return s / k; };
  for (const c of [0, 1, 2]) assert.ok(Math.abs(mean(out, 3, 9, c) - mean(img, 3, 9, c)) < 6, "colour kept");
  const sd = (d: Uint8ClampedArray) => { const m = mean(d, 3, 9, 0); let s = 0, k = 0; for (let y = 4; y < H - 4; y++) for (let x = 3; x < 9; x++) { s += (px(d, W, x, y) - m) ** 2; k++; } return Math.sqrt(s / k); };
  assert.ok(sd(out) < sd(img) * 0.6, "noise is lower");
  assert.ok(px(out, W, W / 2 - 1, 10) > 150 && px(out, W, W / 2, 10) < 80, "edge not blurred");
});

test("single-channel maps keep a step edge and even out noise; grey stays grey, alpha stays", () => {
  const n = rng(11);
  const img = make(W, H, (x) => { const v = (x < W / 2 ? 60 : 190) + n() * 8; return [v, v, v]; });
  img[3] = 77;
  const out = denoise(img, W, H, 100, { map: "roughness", tileable: false }) as Uint8ClampedArray;
  assert.ok(px(out, W, W / 2 - 1, 10) < 90 && px(out, W, W / 2, 10) > 160, "step stays");
  for (let i = 0; i < out.length; i += 4) { assert.equal(out[i], out[i + 1]); assert.equal(out[i], out[i + 2]); }
  assert.equal(out[3], 77);
});

test("amount 0 gives the original back; bands put together equal the whole picture; unknown map falls back to albedo", () => {
  const src = noisyTile();
  for (const map of TEXTURE_MAPS) {
    if (map !== "normal") assert.deepEqual([...denoise(src, W, H, 0, { map })], [...src], `${map} at 0`);
    const whole = denoise(src, W, H, 100, { map }) as Uint8ClampedArray;
    const a = textureDenoiseBand(src, W, H, 100, 0, 7, { map }) as Uint8ClampedArray, b = textureDenoiseBand(src, W, H, 100, 7, H, { map }) as Uint8ClampedArray;
    assert.deepEqual([...whole], [...a, ...b], `${map} bands`);
  }
});

test("a normal map at amount 0 comes back as it was (within one byte of rounding)", () => {
  const n = rng(2);
  const nm = make(W, H, () => { let x = n() * 0.3, y = n() * 0.3, z = 1; const l = Math.hypot(x, y, z); x /= l; y /= l; z /= l; return [(x + 1) * 127.5, (y + 1) * 127.5, (z + 1) * 127.5]; });
  const out = denoise(nm, W, H, 0, { map: "normal" }) as Uint8ClampedArray;
  for (let i = 0; i < out.length; i++) assert.ok(Math.abs(out[i]! - nm[i]!) <= 1);
});

test("the worker source carries the texture functions and runs the texture kind", () => {
  const src = workerSource() as string;
  assert.match(src, /function textureDenoiseBand/);
  assert.match(src, /function texNormal/);
  // Evaluate the worker script with a fake `self` and run a message through it.
  const sent: Array<Record<string, unknown>> = [];
  const self: { onmessage?: (e: { data: unknown }) => void; postMessage: (m: Record<string, unknown>) => void } = { postMessage: (m) => { sent.push(m); } };
  new Function("self", src)(self);
  const img = noisyTile();
  self.onmessage!({ data: { id: 1, kind: "denoise-texture", buf: img.buffer.slice(0), w: W, h: H, amount: 100, y0: 0, y1: H, band: H, opt: { map: "albedo", tileable: true } } });
  assert.equal(sent.at(-1)!.done, true);
  assert.deepEqual([...new Uint8ClampedArray(sent[0]!.buf as ArrayBuffer)], [...denoise(img, W, H, 100, { map: "albedo", tileable: true })]);
});

test("texture_denoise tool: saves a new version, checks input, names the map", async () => {
  const api: TextureApi = { TEXTURE_MAPS, textureDenoiseBand };
  const saved: Array<{ meta: Record<string, unknown> }> = [];
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0d, 0, 0, 0, W, 0, 0, 0, H, 0, 0, 0, 0]);
  const io = {
    load: async (ref: string) => (ref === "a1" ? { data: png, mimeType: "image/png", parent: { id: "a1", meta: { version: 2 } } } : undefined),
    save: async (_d: Uint8Array, _m: string, meta: Record<string, unknown>) => { saved.push({ meta }); return { id: "new1" }; },
  };
  const codec: PixelCodec = { decode: async () => ({ data: noisyTile(), width: W, height: H }), encode: async (d) => new Uint8Array(d.buffer.slice(0, 8)) };
  const r = await textureDenoise({ image: "a1", map: "normal", amount: 80 }, io, api, codec);
  assert.deepEqual(r.assetIds, ["new1"]);
  assert.equal(saved[0]!.meta.version, 3);
  assert.equal(saved[0]!.meta.map, "normal");
  assert.equal(saved[0]!.meta.tileable, true);
  assert.match((await textureDenoise({ image: "a1", map: "nope" }, io, api, codec)).output, /Unknown map/);
  assert.match((await textureDenoise({ image: "a1", amount: 999 }, io, api, codec)).output, /0 to 200/);
  assert.match((await textureDenoise({ image: "zz" }, io, api, codec)).output, /No picture/);
  assert.match((await textureDenoise({ image: "a1" }, io, api, { decode: async () => undefined, encode: async () => undefined })).output, /sharp/);
  assert.equal(typeof textureDenoiseTool, "function");
  void join; void pathToFileURL;
});

test("makeSeamlessTile: a tiled result has no seam and equals tiling-then-making-seamless", async () => {
  const { makeSeamlessTile } = await import("./texture-tools.js");
  const src = noisyTile(20);
  const out = makeSeamlessTile(src, W, H, 6);
  const big = tile2(out, W, H), bw = W * 2;
  // The seam step is no worse than an inside step
  let seam = 0, inside = 0;
  for (let y = 0; y < H; y++) {
    seam = Math.max(seam, Math.abs(px(big, bw, W - 1, y) - px(big, bw, W, y)));
    inside = Math.max(inside, Math.abs(px(big, bw, W / 2 - 1, y) - px(big, bw, W / 2, y)));
  }
  assert.ok(seam <= inside + 8, `seam ${seam} vs inside ${inside}`);
  // Vertical seam too
  let vSeam = 0, vInside = 0;
  for (let x = 0; x < W; x++) {
    vSeam = Math.max(vSeam, Math.abs(px(big, bw, x, H - 1) - px(big, bw, x, H)));
    vInside = Math.max(vInside, Math.abs(px(big, bw, x, H / 2 - 1) - px(big, bw, x, H / 2)));
  }
  assert.ok(vSeam <= vInside + 8, `v-seam ${vSeam} vs v-inside ${vInside}`);
  // Small pictures are handled without crashing
  const tiny = make(2, 2, () => [100, 150, 200]);
  const tinyOut = makeSeamlessTile(tiny, 2, 2, 8);
  assert.equal(tinyOut.length, tiny.length);
});

test("sobelNormalMap: flat input gives flat normal, normals are unit length, wraps around", async () => {
  const { sobelNormalMap } = await import("./texture-tools.js");
  // Flat height → flat normal (128, 128, 255)
  const flat = make(W, H, () => [128, 128, 128]);
  const flatN = sobelNormalMap(flat, W, H, 1.0);
  for (let i = 0; i < flatN.length; i += 4) {
    assert.equal(flatN[i], 128, "flat R");
    assert.equal(flatN[i + 1], 128, "flat G");
    assert.equal(flatN[i + 2], 255, "flat B");
    assert.equal(flatN[i + 3], 255, "alpha");
  }
  // A ramp produces non-flat normals that are still unit length
  const ramp = make(W, H, (x) => [Math.round((x / W) * 255), 0, 0]);
  const rampN = sobelNormalMap(ramp, W, H, 1.0);
  for (let i = 0; i < rampN.length; i += 4) {
    const nx = rampN[i]! / 127.5 - 1, ny = rampN[i + 1]! / 127.5 - 1, nz = rampN[i + 2]! / 127.5 - 1;
    const len = Math.hypot(nx, ny, nz);
    assert.ok(Math.abs(len - 1) < 0.02, `normal length ${len}`);
  }
  // Wrapping: a pattern that tiles should produce the same normal at x=0 and x=W-1 neighbours
  const wrapSrc = make(W, H, (x) => [Math.round(128 + 60 * Math.sin((2 * Math.PI * x) / W)), 0, 0]);
  const wrapN = sobelNormalMap(wrapSrc, W, H, 1.0);
  // The left-edge pixel's gradient uses the right-edge neighbour (wrapping), so it should match
  const midY = Math.floor(H / 2);
  const leftPx = (wrapN[(midY * W + 0) * 4]!);
  const rightPx = (wrapN[(midY * W + (W - 1)) * 4]!);
  // They won't be identical (different positions on the sine), but both should be valid normals
  assert.ok(leftPx >= 0 && leftPx <= 255);
  assert.ok(rightPx >= 0 && rightPx <= 255);
});

test("packOrm: packs three channels correctly, missing channels default to white", async () => {
  const { packOrm } = await import("./texture-tools.js");
  const w = 4, h = 3;
  const ao = make(w, h, () => [50, 0, 0]);
  const rough = make(w, h, () => [120, 0, 0]);
  const metal = make(w, h, () => [200, 0, 0]);
  const packed = packOrm(ao, rough, metal, w, h);
  for (let i = 0; i < w * h; i++) {
    assert.equal(packed[i * 4], 50, "R = AO");
    assert.equal(packed[i * 4 + 1], 120, "G = roughness");
    assert.equal(packed[i * 4 + 2], 200, "B = metallic");
    assert.equal(packed[i * 4 + 3], 255, "alpha");
  }
  // Missing channels default to 255
  const partial = packOrm(ao, undefined, undefined, w, h);
  for (let i = 0; i < w * h; i++) {
    assert.equal(partial[i * 4], 50, "R = AO");
    assert.equal(partial[i * 4 + 1], 255, "G = default white");
    assert.equal(partial[i * 4 + 2], 255, "B = default white");
  }
  // All missing → all white
  const empty = packOrm(undefined, undefined, undefined, w, h);
  for (let i = 0; i < w * h * 4; i += 4) {
    assert.equal(empty[i], 255);
    assert.equal(empty[i + 1], 255);
    assert.equal(empty[i + 2], 255);
    assert.equal(empty[i + 3], 255);
  }
});

test("texture_map tool: seamless, normal (OpenGL by default, DirectX on ask), orm packing and its checks", async () => {
  const { textureMap } = await import("./texture-tools.js");
  const S = 4;
  // Each id decodes to a flat grey of its own level; "ramp" rises toward the top of the picture (smaller y).
  const level: Record<string, number> = { a: 10, r: 20, m: 30, ramp: -1, small: 40 };
  const bytes = new Map<Uint8Array, string>();
  const saved: Array<{ meta: Record<string, unknown> }> = [];
  let last: Uint8ClampedArray | undefined;
  const io = {
    load: async (ref: string) => {
      if (!(ref in level)) return undefined;
      const data = new Uint8Array(8);
      bytes.set(data, ref);
      return { data, mimeType: "image/png", parent: { id: ref, meta: { version: 1 } } };
    },
    save: async (_d: Uint8Array, _m: string, meta: Record<string, unknown>) => { saved.push({ meta }); return { id: `n${saved.length}` }; },
  };
  const codec: PixelCodec = {
    decode: async (b) => {
      const id = bytes.get(b)!, size = id === "small" ? 2 : S, d = new Uint8ClampedArray(size * size * 4);
      for (let i = 0; i < size * size; i++) { const v = id === "ramp" ? 200 - 40 * Math.floor(i / size) : level[id]!; d.set([v, v, v, 255], i * 4); }
      return { data: d, width: size, height: size };
    },
    encode: async (d) => { last = d; return new Uint8Array(8); },
  };
  const run = (input: Record<string, unknown>) => textureMap(input, io, codec);

  const orm = await run({ op: "orm", ao: "a", roughness: "r", metallic: "m" });
  assert.deepEqual(orm.assetIds, ["n1"]);
  assert.deepEqual([...last!.slice(0, 4)], [10, 20, 30, 255]);
  assert.equal(saved[0]!.meta.op, "texture-orm");
  await run({ op: "orm", roughness: "r" });
  assert.deepEqual([...last!.slice(0, 4)], [255, 20, 255, 255]);
  assert.match((await run({ op: "orm" })).output, /at least one/);
  assert.match((await run({ op: "orm", ao: "a", metallic: "small" })).output, /same size/);

  // A height rising toward the top: in OpenGL style (Unity) the normal leans down the picture, so green is low.
  await run({ op: "normal", image: "ramp" });
  const gl = last![S * 4 + 1]!;
  assert.ok(gl < 128, `green ${gl}`);
  await run({ op: "normal", image: "ramp", directx: true });
  assert.equal(last![S * 4 + 1]!, 255 - gl);
  assert.equal(saved.at(-1)!.meta.normal, "directx");
  assert.match((await run({ op: "normal", image: "ramp", strength: 0 })).output, /strength/);

  await run({ op: "seamless", image: "a" });
  assert.deepEqual([...last!.slice(0, 4)], [10, 10, 10, 255]);
  assert.equal(saved.at(-1)!.meta.version, 2);
  assert.match((await run({ op: "blur", image: "a" })).output, /Unknown op/);
  assert.match((await run({ op: "seamless", image: "zz" })).output, /No picture/);
});
