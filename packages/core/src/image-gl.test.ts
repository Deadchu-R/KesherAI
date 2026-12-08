import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// The picture editor's WebGL2 lookup-table path (plugins/image-editor/ui/gl-adjust.js) must give the same bytes as the
// canvas path (adjust.js applyLut). It runs in headless Chromium, which draws WebGL2 in software (no graphics card
// needed); where Playwright or its Chromium is missing (e.g. a Windows CI runner) the test is skipped.

const UI = fileURLToPath(new URL("../../../plugins/image-editor/ui/", import.meta.url));

/** Headless Chromium with the editor's ui folder served at http://kesher.test/, or null when it cannot start. */
async function openPage() {
  try {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch();
    const page = await browser.newPage();
    await page.route("http://kesher.test/**", async (r) => {
      const name = new URL(r.request().url()).pathname.slice(1);
      if (!/^[a-z-]+\.js$/.test(name)) return r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><body></body>" });
      return r.fulfill({ status: 200, contentType: "text/javascript", body: await readFile(UI + name, "utf8") });
    });
    await page.goto("http://kesher.test/");
    return { browser, page };
  } catch {
    return null;
  }
}

test("WebGL2 lookup tables match the canvas path, upright, with per-channel curves and alpha", async (t) => {
  const env = await openPage();
  if (!env) return t.skip("no Playwright Chromium here");
  try {
    const r = await env.page.evaluate(async () => {
      const A = await import("http://kesher.test/adjust.js");
      const { createGlLut } = await import("http://kesher.test/gl-adjust.js");
      const w = 37, h = 23; // odd sizes, so a flipped or shifted result cannot match by chance
      const src = document.createElement("canvas");
      src.width = w;
      src.height = h;
      const g = src.getContext("2d", { willReadFrequently: true })!;
      const img = g.createImageData(w, h);
      for (let i = 0; i < w * h; i++) {
        img.data[i * 4] = (i * 7) % 256;
        img.data[i * 4 + 1] = (i * 13 + 40) % 256;
        img.data[i * 4 + 2] = (i * 29 + 90) % 256;
        img.data[i * 4 + 3] = i < w * (h - 3) ? 255 : 128; // the last rows half see-through
      }
      g.putImageData(img, 0, 0);
      const luts = A.adjToneLuts({ kind: "curves", amount: 100, points: [[0, 20], [128, 160], [255, 240]], channels: { r: [[0, 0], [100, 30], [255, 255]], b: [[0, 255], [255, 0]] } });
      const gl = createGlLut();
      const gpu = gl.apply(src, luts);
      if (!gpu) return { gl: false };
      const out = document.createElement("canvas");
      out.width = w;
      out.height = h;
      const o = out.getContext("2d", { willReadFrequently: true })!;
      o.drawImage(gpu, 0, 0);
      const got = o.getImageData(0, 0, w, h).data;
      o.clearRect(0, 0, w, h);
      o.drawImage(src, 0, 0);
      const d = o.getImageData(0, 0, w, h);
      A.applyLut(d.data, luts);
      o.putImageData(d, 0, 0);
      const want = o.getImageData(0, 0, w, h).data;
      let opaqueDiff = 0, alphaDiff = 0;
      for (let i = 0; i < got.length; i++) {
        const diff = Math.abs(got[i] - want[i]);
        if (want[i - (i % 4) + 3] === 255) opaqueDiff = Math.max(opaqueDiff, diff);
        else alphaDiff = Math.max(alphaDiff, diff);
      }
      // A second, smaller picture reuses the same context.
      const small = document.createElement("canvas");
      small.width = 2;
      small.height = 1;
      const s = small.getContext("2d")!;
      s.fillStyle = "rgb(0,0,0)";
      s.fillRect(0, 0, 1, 1);
      s.fillStyle = "rgb(255,255,255)";
      s.fillRect(1, 0, 1, 1);
      const inv = new Uint8ClampedArray(256).map((_, i) => 255 - i);
      o.clearRect(0, 0, w, h);
      o.drawImage(gl.apply(small, inv)!, 0, 0);
      const two = [...o.getImageData(0, 0, 2, 1).data];
      return { gl: true, opaqueDiff, alphaDiff, two, ready: gl.ready() };
    });
    if (!r.gl) return t.skip("no WebGL2 in this Chromium");
    assert.equal(r.opaqueDiff, 0, "opaque pixels: the same bytes");
    assert.ok((r.alphaDiff ?? 99) <= 2, `half see-through pixels: within rounding (${r.alphaDiff})`);
    assert.deepEqual(r.two, [255, 255, 255, 255, 0, 0, 0, 255]);
    assert.ok(r.ready);
  } finally {
    await env.browser.close();
  }
});

test("WebGL2 vibrance and warmth match the canvas colour maths within one level", async (t) => {
  const env = await openPage();
  if (!env) return t.skip("no Playwright Chromium here");
  try {
    const r = await env.page.evaluate(async () => {
      const A = await import("http://kesher.test/adjust.js");
      const { createGlLut } = await import("http://kesher.test/gl-adjust.js");
      const w = 31, h = 19;
      const src = document.createElement("canvas");
      src.width = w;
      src.height = h;
      const g = src.getContext("2d", { willReadFrequently: true })!;
      const img = g.createImageData(w, h);
      for (let i = 0; i < w * h; i++) {
        img.data[i * 4] = (i * 11) % 256;
        img.data[i * 4 + 1] = (i * 17 + 30) % 256;
        img.data[i * 4 + 2] = (i * 5 + 200) % 256;
        img.data[i * 4 + 3] = 255;
      }
      img.data.set([0, 0, 0, 255, 255, 255, 255, 255], 0); // black and white corners: no division trouble
      g.putImageData(img, 0, 0);
      const gl = createGlLut();
      const out = document.createElement("canvas");
      out.width = w;
      out.height = h;
      const o = out.getContext("2d", { willReadFrequently: true })!;
      const diffs: Record<string, number> = {};
      for (const [kind, amount] of [["warmth", 160], ["warmth", 30], ["vibrance", 200], ["vibrance", 20], ["vibrance", 100]] as const) {
        const gpu = gl.applyColor(src, kind, amount);
        if (!gpu) return { gl: false };
        o.clearRect(0, 0, w, h);
        o.drawImage(gpu, 0, 0);
        const got = o.getImageData(0, 0, w, h).data;
        const want = g.getImageData(0, 0, w, h);
        A.colorPixels(want.data, kind, amount);
        let m = 0;
        for (let i = 0; i < got.length; i++) m = Math.max(m, Math.abs(got[i] - want.data[i]));
        diffs[`${kind}${amount}`] = m;
      }
      return { gl: true, diffs, other: gl.applyColor(src, "sepia", 120) };
    });
    if (!r.gl) return t.skip("no WebGL2 in this Chromium");
    for (const [k, d] of Object.entries(r.diffs ?? {})) assert.ok(d <= 1, `${k}: off by ${d}`);
    assert.equal(r.other, null, "other kinds stay on the canvas path");
  } finally {
    await env.browser.close();
  }
});

test("WebGL2 colour matrices match the canvas CSS filters within two levels, and blur or a range stays on the canvas", async (t) => {
  const env = await openPage();
  if (!env) return t.skip("no Playwright Chromium here");
  try {
    const r = await env.page.evaluate(async () => {
      const A = await import("http://kesher.test/adjust.js");
      const { createGlLut } = await import("http://kesher.test/gl-adjust.js");
      const w = 29, h = 17;
      const src = document.createElement("canvas");
      src.width = w;
      src.height = h;
      const g = src.getContext("2d", { willReadFrequently: true })!;
      const img = g.createImageData(w, h);
      for (let i = 0; i < w * h; i++) {
        img.data[i * 4] = (i * 11) % 256;
        img.data[i * 4 + 1] = (i * 17 + 30) % 256;
        img.data[i * 4 + 2] = (i * 5 + 200) % 256;
        img.data[i * 4 + 3] = 255;
      }
      g.putImageData(img, 0, 0);
      const gl = createGlLut();
      const out = document.createElement("canvas");
      out.width = w;
      out.height = h;
      const o = out.getContext("2d", { willReadFrequently: true })!;
      const ref = document.createElement("canvas");
      ref.width = w;
      ref.height = h;
      const rc = ref.getContext("2d", { willReadFrequently: true })!;
      const diffs: Record<string, number> = {};
      const cases: [string, number][] = [["brightness", 140], ["brightness", 60], ["contrast", 150], ["contrast", 40], ["saturate", 180], ["saturate", 0], ["hue-rotate", 50], ["hue-rotate", 130], ["grayscale", 70], ["grayscale", 200], ["sepia", 80], ["invert", 100], ["invert", 30]];
      for (const [kind, amount] of cases) {
        const adj = { kind, amount };
        const gpu = gl.applyMatrix(src, A.adjMatrix(adj));
        if (!gpu) return { gl: false };
        o.clearRect(0, 0, w, h);
        o.drawImage(gpu, 0, 0);
        const got = o.getImageData(0, 0, w, h).data;
        rc.clearRect(0, 0, w, h);
        rc.filter = A.adjFilter(adj) || "none";
        rc.drawImage(src, 0, 0);
        rc.filter = "none";
        const want = rc.getImageData(0, 0, w, h).data;
        let m = 0;
        for (let i = 0; i < got.length; i++) m = Math.max(m, Math.abs(got[i] - want[i]));
        diffs[`${kind}${amount}`] = m;
      }
      return { gl: true, diffs, blur: A.adjMatrix({ kind: "blur", amount: 100 }), range: A.adjMatrix({ kind: "saturate", amount: 120, range: "reds" }), noMatrix: gl.applyMatrix(src, null) };
    });
    if (!r.gl) return t.skip("no WebGL2 in this Chromium");
    for (const [k, d] of Object.entries(r.diffs ?? {})) assert.ok(d <= 2, `${k}: off by ${d}`);
    assert.equal(r.blur, null);
    assert.equal(r.range, null);
    assert.equal(r.noMatrix, null);
  } finally {
    await env.browser.close();
  }
});

test("without WebGL2 the runner answers null, so the editor keeps the canvas path", async (t) => {
  const env = await openPage();
  if (!env) return t.skip("no Playwright Chromium here");
  try {
    const r = await env.page.evaluate(async () => {
      const { createGlLut } = await import("http://kesher.test/gl-adjust.js");
      const noGl = createGlLut(() => ({ getContext: () => null }) as unknown as HTMLCanvasElement);
      const c = document.createElement("canvas");
      c.width = c.height = 4;
      const lut = new Uint8ClampedArray(256);
      return [noGl.apply(c, lut), noGl.apply(c, lut), noGl.ready(), createGlLut().apply({ width: 0, height: 0 } as HTMLCanvasElement, lut)];
    });
    assert.deepEqual(r, [null, null, false, null]);
  } finally {
    await env.browser.close();
  }
});

test("WebGL2 layer stack (blend modes, masks, opacity, offsets) matches the canvas within two levels (solid) or a few (masked); unknown modes answer null", async (t) => {
  const env = await openPage();
  if (!env) return t.skip("no Playwright Chromium here");
  try {
    const r = await env.page.evaluate(async () => {
      (globalThis as unknown as { __name?: (f: unknown) => unknown }).__name ??= (f: unknown) => f; // the test runner's helper for named functions, missing in the page
      const { createGlStack } = await import("http://kesher.test/gl-blend.js");
      const w = 41, h = 27;
      const make = (cw: number, ch: number, seed: number, alpha: (i: number) => number) => {
        const c = document.createElement("canvas");
        c.width = cw;
        c.height = ch;
        const g = c.getContext("2d", { willReadFrequently: true })!;
        const img = g.createImageData(cw, ch);
        for (let i = 0; i < cw * ch; i++) {
          img.data[i * 4] = (i * 7 + seed) % 256;
          img.data[i * 4 + 1] = (i * 13 + seed * 3) % 256;
          img.data[i * 4 + 2] = (i * 29 + seed * 5) % 256;
          img.data[i * 4 + 3] = alpha(i);
        }
        g.putImageData(img, 0, 0);
        return c;
      };
      const base = make(w, h, 10, () => 255);
      const solid = make(30, 20, 77, () => 255);
      const cut = make(30, 20, 77, (i) => (i % 5 === 0 ? 128 : 255));
      const cutMask = make(30, 20, 5, (i) => (i % 3 === 0 ? 0 : i % 3 === 1 ? 255 : 100));
      const gl = createGlStack();
      const modes = ["source-over", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "soft-light", "difference", "hue", "saturation", "color", "luminosity"];
      const worst: Record<string, number> = {};
      const worstOpaque: Record<string, number> = {};
      let on = true;
      for (const blend of modes) for (const opaque of [true, false]) {
        // opaque: the top layer fully solid, no mask (the common case); else half see-through pixels and a mask
        const top = opaque ? solid : cut;
        const mask = opaque ? null : cutMask;
        const items = [{ canvas: base, x: 0, y: 0, opacity: 1, blend: "source-over" }, { canvas: top, x: 6, y: 4, opacity: 0.6, blend, mask }];
        const gpu = gl.compose(w, h, items);
        if (!gpu) { on = false; break; }
        const got = document.createElement("canvas");
        got.width = w;
        got.height = h;
        const a = got.getContext("2d", { willReadFrequently: true })!;
        a.drawImage(gpu, 0, 0);
        // The canvas path: the layer cut by its mask, then drawn with its opacity and blend mode.
        const want = document.createElement("canvas");
        want.width = w;
        want.height = h;
        const b = want.getContext("2d", { willReadFrequently: true })!;
        b.drawImage(base, 0, 0);
        const shown = document.createElement("canvas");
        shown.width = 30;
        shown.height = 20;
        const s = shown.getContext("2d")!;
        s.drawImage(top, 0, 0);
        if (mask) {
          s.globalCompositeOperation = "destination-in";
          s.drawImage(mask, 0, 0);
        }
        b.globalAlpha = 0.6;
        b.globalCompositeOperation = blend as GlobalCompositeOperation;
        b.drawImage(shown, 6, 4);
        const x = a.getImageData(0, 0, w, h).data;
        const y = b.getImageData(0, 0, w, h).data;
        let m = 0;
        for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - y[i]));
        (opaque ? worstOpaque : worst)[blend] = m;
      }
      if (!on) return { gl: false };
      const refused = [gl.compose(w, h, [{ canvas: base, x: 0, y: 0, opacity: 1, blend: "no-such-mode" }]), gl.compose(w, h, [])];
      const sized = gl.compose(w, h, [{ canvas: base, x: 0, y: 0, opacity: 1, blend: "source-over", mask: cutMask }]);
      return { gl: true, worst, worstOpaque, refused, sized, ready: gl.ready() };
    });
    if (!r.gl) return t.skip("no WebGL2 in this Chromium");
    for (const [mode, diff] of Object.entries(r.worstOpaque ?? {})) assert.ok((diff as number) <= 2, `${mode}: within two levels (${diff})`);
    // With see-through pixels and a mask the canvas rounds each step, and dodge / burn divide by it: a few levels.
    for (const [mode, diff] of Object.entries(r.worst ?? {})) assert.ok((diff as number) <= 5, `${mode}: masked and see-through, within a few levels (${diff})`);
    assert.deepEqual(r.refused, [null, null], "an unsupported mode or nothing to compose: the canvas path");
    assert.equal(r.sized, null, "a mask of another size: the canvas path");
    assert.ok(r.ready);
  } finally {
    await env.browser.close();
  }
});

test("WebGL2 stack with adjustment layers (tables, colour matrix, mask, opacity) matches the canvas path within two levels; broken tables, matrices and odd masks answer null", async (t) => {
  const env = await openPage();
  if (!env) return t.skip("no Playwright Chromium here");
  try {
    const r = await env.page.evaluate(async () => {
      (globalThis as unknown as { __name?: (f: unknown) => unknown }).__name ??= (f: unknown) => f;
      const A = await import("http://kesher.test/adjust.js");
      const { createGlStack } = await import("http://kesher.test/gl-blend.js");
      const w = 33, h = 21;
      const canvas = (cw: number, ch: number) => { const c = document.createElement("canvas"); c.width = cw; c.height = ch; return c; };
      const base = canvas(w, h);
      const bg = base.getContext("2d", { willReadFrequently: true })!;
      const img = bg.createImageData(w, h);
      for (let i = 0; i < w * h; i++) {
        img.data[i * 4] = (i * 7) % 256;
        img.data[i * 4 + 1] = (i * 13 + 40) % 256;
        img.data[i * 4 + 2] = (i * 29 + 90) % 256;
        img.data[i * 4 + 3] = 255;
      }
      bg.putImageData(img, 0, 0);
      const mask = canvas(w, h);
      const mg = mask.getContext("2d", { willReadFrequently: true })!;
      const md = mg.createImageData(w, h);
      for (let i = 0; i < w * h; i++) md.data[i * 4 + 3] = i % 3 === 0 ? 0 : i % 3 === 1 ? 255 : 120;
      mg.putImageData(md, 0, 0);
      const luts = A.adjToneLuts({ kind: "curves", amount: 100, points: [[0, 20], [128, 160], [255, 240]], channels: { r: [[0, 0], [100, 30], [255, 255]] } });
      const matrix = A.adjMatrix({ kind: "contrast", amount: 140 });
      const gl = createGlStack();
      const out = canvas(w, h);
      const o = out.getContext("2d", { willReadFrequently: true })!;
      const worst: Record<string, number> = {};
      for (const [name, adj, filter, m] of [["tables", { luts }, null, null], ["matrix", { matrix }, A.adjFilter({ kind: "contrast", amount: 140 }), null], ["matrix masked", { matrix }, A.adjFilter({ kind: "contrast", amount: 140 }), mask]] as const) {
        const gpu = gl.compose(w, h, [{ canvas: base, x: 0, y: 0, opacity: 1, blend: "source-over" }, { adj, opacity: 0.7, mask: m }]);
        if (!gpu) return { gl: false };
        o.clearRect(0, 0, w, h);
        o.drawImage(gpu, 0, 0);
        const got = o.getImageData(0, 0, w, h).data;
        // The canvas path (editor.js adjusted()): the adjusted copy, cut by the mask, drawn with the opacity.
        const fx = canvas(w, h);
        const f = fx.getContext("2d", { willReadFrequently: true })!;
        if (filter) { f.filter = filter; f.drawImage(base, 0, 0); f.filter = "none"; }
        else {
          f.drawImage(base, 0, 0);
          const d = f.getImageData(0, 0, w, h);
          A.applyLut(d.data, luts);
          f.putImageData(d, 0, 0);
        }
        if (m) { f.globalCompositeOperation = "destination-in"; f.drawImage(m, 0, 0); }
        const ref = canvas(w, h);
        const rc = ref.getContext("2d", { willReadFrequently: true })!;
        rc.drawImage(base, 0, 0);
        rc.globalAlpha = 0.7;
        rc.drawImage(fx, 0, 0);
        const want = rc.getImageData(0, 0, w, h).data;
        let diff = 0;
        for (let i = 0; i < got.length; i++) diff = Math.max(diff, Math.abs(got[i] - want[i]));
        worst[name] = diff;
      }
      const refused = [
        gl.compose(w, h, [{ adj: { matrix: { rows: [1], offset: [0, 0, 0] } }, opacity: 1 }]),
        gl.compose(w, h, [{ adj: { luts: [new Uint8ClampedArray(256)] }, opacity: 1 }]),
        gl.compose(w, h, [{ adj: { matrix }, opacity: 1, mask: canvas(5, 5) }]),
      ];
      return { gl: true, worst, refused };
    });
    if (!r.gl) return t.skip("no WebGL2 in this Chromium");
    for (const [name, diff] of Object.entries(r.worst ?? {})) assert.ok((diff as number) <= 2, `${name}: within two levels (${diff})`);
    assert.deepEqual(r.refused, [null, null, null], "a broken table / matrix or a mask of another size: the canvas path");
  } finally {
    await env.browser.close();
  }
});

test("WebGL2 stack with Vibrance and Warmth adjustment layers (opacity, mask) matches colorPixels within two levels; an unknown colour kind answers null", async (t) => {
  const env = await openPage();
  if (!env) return t.skip("no Playwright Chromium here");
  try {
    const r = await env.page.evaluate(async () => {
      (globalThis as unknown as { __name?: (f: unknown) => unknown }).__name ??= (f: unknown) => f;
      const A = await import("http://kesher.test/adjust.js");
      const { createGlStack } = await import("http://kesher.test/gl-blend.js");
      const w = 33, h = 21;
      const canvas = () => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
      const base = canvas();
      const bg = base.getContext("2d", { willReadFrequently: true })!;
      const img = bg.createImageData(w, h);
      for (let i = 0; i < w * h; i++) {
        img.data[i * 4] = (i * 7) % 256;
        img.data[i * 4 + 1] = (i * 13 + 40) % 256;
        img.data[i * 4 + 2] = (i * 29 + 90) % 256;
        img.data[i * 4 + 3] = 255;
      }
      bg.putImageData(img, 0, 0);
      const mask = canvas();
      const mg = mask.getContext("2d", { willReadFrequently: true })!;
      const md = mg.createImageData(w, h);
      for (let i = 0; i < w * h; i++) md.data[i * 4 + 3] = i % 3 === 0 ? 0 : i % 3 === 1 ? 255 : 120;
      mg.putImageData(md, 0, 0);
      const gl = createGlStack();
      const worst: Record<string, number> = {};
      for (const [kind, amount, m] of [["vibrance", 170, null], ["warmth", 40, null], ["warmth", 160, mask]] as const) {
        const gpu = gl.compose(w, h, [{ canvas: base, x: 0, y: 0, opacity: 1, blend: "source-over" }, { adj: { color: { kind, amount } }, opacity: 0.7, mask: m }]);
        if (!gpu) return { gl: false };
        const out = canvas();
        const o = out.getContext("2d", { willReadFrequently: true })!;
        o.drawImage(gpu, 0, 0);
        const got = o.getImageData(0, 0, w, h).data;
        // The canvas path (editor.js adjusted()): colorPixels on a copy, cut by the mask, drawn with the opacity.
        const fx = canvas();
        const f = fx.getContext("2d", { willReadFrequently: true })!;
        f.drawImage(base, 0, 0);
        const d = f.getImageData(0, 0, w, h);
        A.colorPixels(d.data, kind, amount);
        f.putImageData(d, 0, 0);
        if (m) { f.globalCompositeOperation = "destination-in"; f.drawImage(m, 0, 0); }
        const ref = canvas();
        const rc = ref.getContext("2d", { willReadFrequently: true })!;
        rc.drawImage(base, 0, 0);
        rc.globalAlpha = 0.7;
        rc.drawImage(fx, 0, 0);
        const want = rc.getImageData(0, 0, w, h).data;
        let diff = 0;
        for (let i = 0; i < got.length; i++) diff = Math.max(diff, Math.abs(got[i] - want[i]));
        worst[`${kind} ${amount}${m ? " masked" : ""}`] = diff;
      }
      const refused = gl.compose(w, h, [{ adj: { color: { kind: "sparkle", amount: 150 } }, opacity: 1 }]);
      return { gl: true, worst, refused };
    });
    if (!r.gl) return t.skip("no WebGL2 in this Chromium");
    for (const [name, diff] of Object.entries(r.worst ?? {})) assert.ok((diff as number) <= 2, `${name}: within two levels (${diff})`);
    assert.equal(r.refused, null, "an unknown colour kind: the canvas path");
  } finally {
    await env.browser.close();
  }
});
