import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { FX_KINDS, applyFx, applyFxAsync, resetFxWorker, cleanFx, defaultFx, grain, isNeutral, tiltMap, unsharp, variableBlur, vignette } from "../../../plugins/image-editor/ui/effects.js";

/** A w*h opaque picture filled by `f(x, y)` (grey level). */
function grey(w: number, h: number, f: (x: number, y: number) => number) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set([f(x, y), f(x, y), f(x, y), 255], (y * w + x) * 4);
  return d;
}
const at = (d: Uint8ClampedArray, w: number, x: number, y: number) => d[(y * w + x) * 4]!;

test("cleanFx clamps, snaps and rejects unknown kinds", () => {
  assert.equal(cleanFx({ kind: "evil" }), null);
  assert.equal(cleanFx(null), null);
  const c = cleanFx({ kind: "unsharp", amount: 9999, radius: "x", threshold: -5, extra: 1 });
  assert.deepEqual(c, { kind: "unsharp", amount: 500, radius: 1.5, threshold: 0 });
  for (const k of FX_KINDS) assert.deepEqual(cleanFx(defaultFx(k)), defaultFx(k));
  assert.equal(isNeutral({ kind: "grain", amount: 0 }), true);
  assert.equal(isNeutral({ kind: "lensblur", radius: 3 }), false);
});

test("unsharp raises contrast at an edge and leaves flat areas and a zero amount alone", () => {
  const w = 20, h = 4;
  const src = grey(w, h, (x) => (x < 10 ? 80 : 160));
  const d = Uint8ClampedArray.from(src);
  unsharp(d, w, h, { amount: 200, radius: 2, threshold: 0 });
  assert.ok(at(d, w, 9, 1) < 80, "dark side gets darker");
  assert.ok(at(d, w, 10, 1) > 160, "light side gets lighter");
  assert.equal(at(d, w, 1, 1), 80);
  const z = Uint8ClampedArray.from(src);
  unsharp(z, w, h, { amount: 0, radius: 2, threshold: 0 });
  assert.deepEqual([...z], [...src]);
  const t = Uint8ClampedArray.from(src);
  unsharp(t, w, h, { amount: 200, radius: 2, threshold: 100 }); // every difference is under the threshold
  assert.deepEqual([...t], [...src]);
});

test("vignette darkens corners, keeps the centre, and a negative amount lightens", () => {
  const w = 40, h = 30;
  const d = grey(w, h, () => 128);
  vignette(d, w, h, { amount: 100, size: 40, feather: 60, roundness: 0 });
  assert.equal(at(d, w, 20, 15), 128);
  assert.ok(at(d, w, 0, 0) < 20);
  const l = grey(w, h, () => 128);
  vignette(l, w, h, { amount: -100, size: 40, feather: 60, roundness: 100 });
  assert.ok(at(l, w, 0, 0) > 230);
  assert.equal(l[3], 255, "alpha is never touched");
});

test("grain is repeatable per seed, differs between seeds, favours midtones", () => {
  const w = 32, h = 32;
  const a = grey(w, h, () => 128), b = grey(w, h, () => 128), c = grey(w, h, () => 128);
  grain(a, w, h, { amount: 50, size: 1, colour: 0, seed: 3 });
  grain(b, w, h, { amount: 50, size: 1, colour: 0, seed: 3 });
  grain(c, w, h, { amount: 50, size: 1, colour: 0, seed: 4 });
  assert.deepEqual([...a], [...b]);
  assert.notDeepEqual([...a], [...c]);
  assert.equal(a[0], a[1], "grey grain: red = green");
  const col = grey(w, h, () => 128);
  grain(col, w, h, { amount: 50, size: 2.5, colour: 100, seed: 3 });
  assert.ok([...col].some((v, i) => i % 4 === 0 && v !== col[i + 1]), "colour grain differs per channel");
  const white = grey(w, h, () => 255), mid = grey(w, h, () => 128);
  grain(white, w, h, { amount: 100, size: 1, colour: 0, seed: 1 });
  grain(mid, w, h, { amount: 100, size: 1, colour: 0, seed: 1 });
  const spread = (d: Uint8ClampedArray, base: number) => { let s = 0; for (let i = 0; i < d.length; i += 4) s += Math.abs(d[i]! - base); return s; };
  assert.ok(spread(white, 255) < spread(mid, 128) * 0.6, "white moves less than mid grey (and only downward)");
});

test("variableBlur blurs where the map says and keeps the rest sharp; edges get no halo", () => {
  const w = 30, h = 6;
  const src = grey(w, h, (x) => (x < 15 ? 0 : 255));
  const map = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) map[y * w + x] = x < 15 ? 0 : 1; // right half only
  const d = Uint8ClampedArray.from(src);
  variableBlur(d, w, h, map, 6);
  assert.equal(at(d, w, 3, 2), 0);
  assert.equal(at(d, w, 14, 2), 0, "sharp half untouched");
  assert.ok(at(d, w, 15, 2) < 255 && at(d, w, 15, 2) > 0, "blurred half softens the edge");
  // a transparent picture edge: colour stays the colour, only alpha softens
  const e = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < 10; x++) e.set([200, 50, 50, 255], (y * w + x) * 4);
  variableBlur(e, w, h, new Float32Array(w * h).fill(1), 4);
  const o = 10 * 4; // just outside the shape, row 0
  assert.ok(e[o + 3]! > 0 && e[o + 3]! < 255);
  assert.ok(Math.abs(e[o]! - 200) <= 2 && Math.abs(e[o + 1]! - 50) <= 2, "colour not darkened");
});

test("tiltMap is sharp in the band and full outside; angle tilts it", () => {
  const w = 40, h = 40;
  const m = tiltMap(w, h, { center: 50, band: 20, feather: 20, angle: 0 });
  assert.equal(m[20 * w + 5], 0);
  assert.equal(m[0 * w + 5], 1);
  const t = tiltMap(w, h, { center: 50, band: 10, feather: 10, angle: 45 });
  assert.equal(t[20 * w + 20], 0);
  assert.notDeepEqual([...t], [...tiltMap(w, h, { center: 50, band: 10, feather: 10, angle: 0 })]);
});

test("applyFx: lens blur follows the mask, tilt-shift runs, scale shrinks the radius", () => {
  const w = 24, h = 24;
  const src = grey(w, h, (x) => (x < 12 ? 0 : 255));
  const mask = new Uint8Array(w * h).fill(0);
  const d = Uint8ClampedArray.from(src);
  applyFx(d, w, h, { kind: "lensblur", radius: 8 }, { mask });
  assert.deepEqual([...d], [...src], "an all-black mask means no blur");
  const e = Uint8ClampedArray.from(src);
  applyFx(e, w, h, { kind: "lensblur", radius: 8 }); // no mask: even blur
  assert.ok(at(e, w, 12, 5) > 0 && at(e, w, 12, 5) < 255);
  const f = Uint8ClampedArray.from(src);
  applyFx(f, w, h, { kind: "tiltshift", radius: 8, center: 50, band: 20, feather: 40, angle: 0 });
  assert.equal(at(f, w, 20, 12), 255, "inside the band stays sharp");
  assert.ok(at(f, w, 11, 0) > 0 || at(f, w, 12, 0) < 255, "outside the band the edge softens");
  const small = Uint8ClampedArray.from(src);
  applyFx(small, w, h, { kind: "lensblur", radius: 8 }, { scale: 0.1 }); // radius 0.8 px: tiny change
  assert.ok(Math.abs(at(small, w, 12, 5) - 255) < Math.abs(at(e, w, 12, 5) - 255));
});

import { effectImage, effectImageTool, type EffectsApi } from "./image-effect-tools.js";
import type { PixelCodec } from "./texture-tools.js";
// @ts-expect-error plain browser JS, no types
import * as FXM from "../../../plugins/image-editor/ui/effects.js";

function fxSample(): Uint8ClampedArray {
  const d = new Uint8ClampedArray(8 * 8 * 4);
  for (let i = 0; i < d.length; i++) d[i] = (i * 37) % 256;
  return d;
}

test("applyFxAsync: without a Worker it gives the pixels of applyFx", async () => {
  resetFxWorker();
  const fx = defaultFx("vignette");
  const a = fxSample(), b = fxSample();
  applyFx(a, 8, 8, fx);
  const res = await applyFxAsync(b, 8, 8, fx);
  assert.equal(res, b);
  assert.deepEqual([...b], [...a]);
});

test("applyFxAsync: a failing worker falls back to the main thread", async () => {
  resetFxWorker();
  const fx = defaultFx("vignette");
  const a = fxSample(), b = fxSample();
  applyFx(a, 8, 8, fx);
  const factory = () => ({ postMessage() { throw new Error("no"); }, terminate() {} });
  await applyFxAsync(b, 8, 8, fx, { workerFactory: factory });
  assert.deepEqual([...b], [...a]);
  resetFxWorker();
});

test("applyFxAsync: a newer call for the same layer drops the older answer", async () => {
  resetFxWorker();
  const fx = defaultFx("vignette");
  type Msg = { id: number; buffer: ArrayBuffer };
  const sent: Msg[] = [];
  const w: { postMessage: (m: Msg) => void; terminate: () => void; onmessage?: (e: { data: unknown }) => void } = {
    postMessage: (m) => { sent.push(m); },
    terminate() {},
  };
  const layer = {};
  const d1 = fxSample(), d2 = fxSample();
  const p1 = applyFxAsync(d1, 8, 8, fx, { layer, workerFactory: () => w });
  const p2 = applyFxAsync(d2, 8, 8, fx, { layer });
  assert.equal(sent.length, 2);
  const answer = (m: Msg) => {
    const x = new Uint8ClampedArray(m.buffer);
    applyFx(x, 8, 8, fx);
    w.onmessage?.({ data: { id: m.id, buffer: x.buffer } });
  };
  answer(sent[0]);
  answer(sent[1]);
  assert.equal(await p1, null);
  assert.equal(await p2, d2);
  const want = fxSample();
  applyFx(want, 8, 8, fx);
  assert.deepEqual([...d2], [...want]);
  assert.deepEqual([...d1], [...fxSample()]);
  resetFxWorker();
});

test("effect_image tool: applies effects in order, saves a new version, checks input", async () => {
  const api = FXM as EffectsApi;
  const saved: Array<{ meta: Record<string, unknown> }> = [];
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0d, 0, 0, 0, 40, 0, 0, 0, 30, 0, 0, 0, 0]);
  const io = {
    load: async (ref: string) => (ref === "a1" ? { data: png, mimeType: "image/png", parent: { id: "a1", meta: { version: 1 } } } : undefined),
    save: async (_d: Uint8Array, _m: string, meta: Record<string, unknown>) => { saved.push({ meta }); return { id: "new1" }; },
  };
  let out: Uint8ClampedArray | undefined;
  const codec: PixelCodec = { decode: async () => ({ data: grey(40, 30, () => 128), width: 40, height: 30 }), encode: async (d) => { out = d; return new Uint8Array(4); } };
  const r = await effectImage({ image: "a1", effects: [{ kind: "vignette", amount: 100, size: 20 }, { kind: "grain", amount: 0 }, { kind: "bogus" }] }, io, api, codec);
  assert.match(r.output, /Unknown effect/, "one bad kind refuses the whole call");
  const ok = await effectImage({ image: "a1", effects: [{ kind: "vignette", amount: 100, size: 20 }, { kind: "grain", amount: 0 }] }, io, api, codec);
  assert.deepEqual(ok.assetIds, ["new1"]);
  assert.match(ok.output, /Applied vignette/);
  assert.ok(at(out!, 40, 0, 0) < 60 && at(out!, 40, 20, 15) === 128);
  assert.equal(saved[0]!.meta.version, 2);
  assert.deepEqual(saved[0]!.meta.effects, ["vignette"]);
  assert.match((await effectImage({ image: "a1", effects: [] }, io, api, codec)).output, /Give effects/);
  assert.match((await effectImage({ image: "a1", effects: [{ kind: "grain", amount: 0 }] }, io, api, codec)).output, /zero strength/);
  assert.match((await effectImage({ image: "zz", effects: [{ kind: "vignette" }] }, io, api, codec)).output, /No picture/);
  assert.match((await effectImage({ image: "a1", effects: Array(7).fill({ kind: "vignette" }) }, io, api, codec)).output, /At most/);
  assert.match((await effectImage({ image: "a1", effects: [{ kind: "vignette" }] }, io, api, { decode: async () => undefined, encode: async () => undefined })).output, /sharp/);
  assert.equal(typeof effectImageTool, "function");
});

test("Gaussian blur softens an edge evenly and keeps flat areas; radius 0 changes nothing", () => {
  const w = 20, h = 6, d = grey(w, h, (x) => (x < 10 ? 0 : 200)), same = Uint8ClampedArray.from(d);
  applyFx(same, w, h, cleanFx({ kind: "blur", radius: 0 })!);
  assert.deepEqual(same, d);
  applyFx(d, w, h, cleanFx({ kind: "blur", radius: 3 })!);
  const at = (x: number) => d[(2 * w + x) * 4]!;
  assert.ok(at(9) > 20 && at(10) < 180, "the edge is mixed");
  assert.equal(at(0), 0);
  assert.equal(at(19), 200);
});

test("effects worker start script: a classic script that keeps early messages until the import is done", async () => {
  const src = (FXM as unknown as { fxWorkerSource(url: string): string }).fxWorkerSource("http://x/effects-worker.js");
  const got: unknown[] = [];
  const scope: { onmessage?: (e: unknown) => void; postMessage: (m: unknown) => void } = { onmessage: undefined, postMessage: (m) => got.push(m) };
  const start = (load: (url: string) => Promise<unknown>) => new Function("scope", "load", `with (scope) { ${src.replace("import(", "load(")} }`)(scope, load);
  let loaded = () => {};
  start((url) => {
    assert.equal(url, "http://x/effects-worker.js");
    return new Promise<void>((ok) => { loaded = () => { scope.onmessage = (e) => got.push(e); ok(); }; });
  });
  scope.onmessage?.("early");
  assert.deepEqual(got, []);
  loaded();
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(got, ["early"]);
  got.length = 0;
  start(() => Promise.reject(new Error("blocked")));
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(got, [{ failed: true }]);
});

test("applyFxAsync: a worker that could not load its files leaves the work to the page", async () => {
  resetFxWorker();
  const fx = defaultFx("vignette");
  const a = fxSample(), b = fxSample();
  applyFx(a, 8, 8, fx);
  const w: { postMessage: () => void; terminate: () => void; onmessage?: (e: { data: unknown }) => void } = { postMessage() {}, terminate() {} };
  const p = applyFxAsync(b, 8, 8, fx, { workerFactory: () => w });
  w.onmessage?.({ data: { failed: true } });
  assert.equal(await p, b);
  assert.deepEqual([...b], [...a]);
  resetFxWorker();
});
