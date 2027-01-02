/* global Worker, Blob, URL, setTimeout */
// Live picture effects for the picture editor (Photoshop's Unsharp Mask, Post-Crop Vignetting, Add Noise, Lens Blur,
// Tilt-Shift and Gaussian blur): pure pixel code, no page access, tested on its own (packages/core/src/image-effects.test.ts). The
// editor keeps an effect as an effect layer (an adjustment layer of kind "fx"), so it stays editable, can be masked,
// hidden or clipped, and never touches pixels; the `effect_image` chat tool runs the very same functions.
//
// Every function works on RGBA bytes (`Uint8ClampedArray`, w*h*4) in place and leaves alpha alone, except the blurs,
// which blur premultiplied colour so a soft edge does not get a dark halo.

import { blurMap } from "./layer-styles.js";

/** The effects, in the order of the list. */
export const FX_KINDS = ["unsharp", "vignette", "grain", "lensblur", "tiltshift", "blur"];

/**
 * The sliders of each effect: [key, min, max, step, default]. Pixel sizes are for the picture's full size.
 * `lensblur` takes its strength map from the layer's mask (white = most blur); with no mask it blurs everything evenly.
 */
export const FX_PARAMS = {
  unsharp: [["amount", 0, 500, 1, 100], ["radius", 0.1, 20, 0.1, 1.5], ["threshold", 0, 100, 1, 0]],
  vignette: [["amount", -100, 100, 1, 50], ["size", 0, 100, 1, 50], ["feather", 0, 100, 1, 60], ["roundness", 0, 100, 1, 0]],
  grain: [["amount", 0, 100, 1, 25], ["size", 1, 10, 0.5, 1.5], ["colour", 0, 100, 1, 0], ["seed", 1, 999, 1, 1]],
  lensblur: [["radius", 0, 60, 1, 12]],
  tiltshift: [["radius", 0, 60, 1, 14], ["center", 0, 100, 1, 50], ["band", 0, 100, 1, 25], ["feather", 0, 100, 1, 50], ["angle", -90, 90, 1, 0]],
  blur: [["radius", 0, 60, 0.5, 4]],
};

/** The effects whose blur strength comes from the layer's mask (so the mask must not cut the result a second time). */
export const MASK_AS_MAP = ["lensblur"];

/** Params that are lengths in pixels: they scale when the effect runs on a smaller copy of the picture. */
const PIXEL_PARAMS = { unsharp: ["radius"], grain: ["size"], lensblur: ["radius"], tiltshift: ["radius"], vignette: [], blur: ["radius"] };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const snapTo = (v, min, step) => Math.round((v - min) / step) * step + min;

/**
 * The starting settings of an effect.
 * @param {string} kind one of {@link FX_KINDS}
 * @returns {Record<string, number|string> | null} `{kind, ...sliders}`, or null for an unknown kind
 */
export function defaultFx(kind) {
  if (!FX_KINDS.includes(kind)) return null;
  const fx = { kind };
  for (const [k, , , , def] of FX_PARAMS[kind]) fx[k] = def;
  return fx;
}

/**
 * Effect settings from an untrusted source (a project file, a tool call): a known kind and every slider a plain number
 * inside its range; a missing slider takes its default.
 * @param {unknown} raw whatever was given
 * @returns {Record<string, number|string> | null} clean settings, or null when the kind is unknown
 */
export function cleanFx(raw) {
  if (!raw || typeof raw !== "object" || !FX_KINDS.includes(raw.kind)) return null;
  const fx = { kind: raw.kind };
  for (const [k, min, max, step, def] of FX_PARAMS[raw.kind]) {
    const v = Number(raw[k]);
    fx[k] = Number.isFinite(v) ? clamp(Number(snapTo(clamp(v, min, max), min, step).toFixed(3)), min, max) : def;
  }
  return fx;
}

/** Whether the effect changes nothing (so it can be skipped). */
export function isNeutral(fx) {
  switch (fx.kind) {
    case "unsharp": return fx.amount === 0;
    case "vignette": return fx.amount === 0;
    case "grain": return fx.amount === 0;
    default: return fx.radius === 0;
  }
}

/**
 * Blurs a plane with the picture's edge pixels repeated outward (the box blur treats outside as empty, which would darken
 * the border of a picture). Returns a new plane; `a` is not changed.
 * @param {Float32Array} a w*h values
 * @param {number} w width
 * @param {number} h height
 * @param {number} sigma blur radius in px
 * @returns {Float32Array} the blurred plane
 */
export function blurEdge(a, w, h, sigma) {
  const r = Math.round(sigma);
  if (r < 1) return Float32Array.from(a);
  const pad = 3 * r + 2, pw = w + 2 * pad, ph = h + 2 * pad;
  const big = new Float32Array(pw * ph);
  for (let y = 0; y < ph; y++) {
    const sy = clamp(y - pad, 0, h - 1) * w;
    for (let x = 0; x < pw; x++) big[y * pw + x] = a[sy + clamp(x - pad, 0, w - 1)];
  }
  blurMap(big, pw, ph, sigma);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = big[(y + pad) * pw + x + pad];
  return out;
}

/** 32-bit hash of a grid point and a seed (Wang-style integer mix): the same input always gives the same noise. */
function hash(x, y, seed) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

/** Roughly normal noise (mean 0, sd 1) from three hashes. */
const gauss = (x, y, seed) => ((hash(x, y, seed) + hash(x, y, seed + 7919) + hash(x, y, seed + 104729)) - 1.5) * 2;

/**
 * Unsharp mask: adds back the difference between the picture and a blurred copy.
 * @param {Uint8ClampedArray} data RGBA bytes, changed in place
 * @param {number} w width
 * @param {number} h height
 * @param {{amount: number, radius: number, threshold: number}} p amount in % (100 = the difference once), blur radius in px, threshold 0-100 (differences smaller than this, in levels, are left alone)
 * @param {number} [scale] 1 = full size; a smaller copy of the picture scales the radius
 */
export function unsharp(data, w, h, p, scale = 1) {
  const k = p.amount / 100;
  if (!k) return;
  const n = w * h;
  const plane = new Float32Array(n);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < n; i++) plane[i] = data[i * 4 + c];
    const blur = blurEdge(plane, w, h, p.radius * scale);
    for (let i = 0; i < n; i++) {
      const d = plane[i] - blur[i];
      if (Math.abs(d) < p.threshold) continue;
      data[i * 4 + c] = plane[i] + d * k; // the clamped array rounds and clips
    }
  }
}

/**
 * Vignette: darkens (amount above 0) or lightens (below 0) the edges and corners.
 * @param {Uint8ClampedArray} data RGBA bytes, changed in place
 * @param {number} w width
 * @param {number} h height
 * @param {{amount: number, size: number, feather: number, roundness: number}} p amount -100..100; size = how much of the picture stays clear (0-100); feather = how soft the edge is (0-100); roundness 0 follows the picture's shape, 100 is a circle
 */
export function vignette(data, w, h, p) {
  const a = p.amount / 100;
  if (!a) return;
  const cx = w / 2, cy = h / 2;
  const half = Math.hypot(cx, cy);
  const r = clamp(p.roundness / 100, 0, 1);
  const rx = cx + (half - cx) * r, ry = cy + (half - cy) * r;
  const corner = Math.hypot(cx / rx, cy / ry); // distance of a corner in the scaled space: 1 at the corners = corner
  const start = p.size / 100, ramp = Math.max(0.02, p.feather / 100);
  for (let y = 0; y < h; y++) {
    const dy = (y + 0.5 - cy) / ry;
    for (let x = 0; x < w; x++) {
      const dx = (x + 0.5 - cx) / rx;
      const d = Math.hypot(dx, dy) / corner;
      let t = clamp((d - start) / ramp, 0, 1);
      if (t <= 0) continue;
      t = t * t * (3 - 2 * t);
      const i = (y * w + x) * 4;
      if (a > 0) {
        const f = 1 - a * t;
        data[i] *= f; data[i + 1] *= f; data[i + 2] *= f;
      } else {
        const f = -a * t;
        data[i] += (255 - data[i]) * f; data[i + 1] += (255 - data[i + 1]) * f; data[i + 2] += (255 - data[i + 2]) * f;
      }
    }
  }
}

/**
 * Film grain: noise that is stronger in the midtones, the same every time for one seed (so a slider does not shimmer).
 * @param {Uint8ClampedArray} data RGBA bytes, changed in place
 * @param {number} w width
 * @param {number} h height
 * @param {{amount: number, size: number, colour: number, seed: number}} p amount 0-100; size = grain size in px (above 1 the noise is smoothed between grid points); colour 0 = grey grain, 100 = each colour separate; seed picks the pattern
 * @param {number} [scale] 1 = full size; a smaller copy of the picture scales the grain size
 */
export function grain(data, w, h, p, scale = 1) {
  const amp = p.amount * 0.6; // sd in levels at the strongest point (amount 100)
  if (!amp) return;
  const s = Math.max(1, p.size * scale);
  const col = clamp(p.colour / 100, 0, 1);
  const seed = p.seed | 0;
  const smooth = s > 1.01;
  const at = (gx, gy, c) => gauss(gx, gy, seed * 3 + c);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let m, r, g, b;
      if (smooth) {
        const fx = x / s, fy = y / s, gx = Math.floor(fx), gy = Math.floor(fy), tx = fx - gx, ty = fy - gy;
        const bil = (c) => { const top = at(gx, gy, c) * (1 - tx) + at(gx + 1, gy, c) * tx, bot = at(gx, gy + 1, c) * (1 - tx) + at(gx + 1, gy + 1, c) * tx; return top * (1 - ty) + bot * ty; };
        m = bil(0); r = col ? bil(1) : 0; g = col ? bil(2) : 0; b = col ? bil(3) : 0;
      } else {
        m = at(x, y, 0); r = col ? at(x, y, 1) : 0; g = col ? at(x, y, 2) : 0; b = col ? at(x, y, 3) : 0;
      }
      const lum = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
      const wgt = 1 - 0.7 * (2 * lum - 1) ** 2; // midtones 1, pure black or white 0.3
      const k = amp * wgt;
      data[i] += k * (m * (1 - col) + r * col);
      data[i + 1] += k * (m * (1 - col) + g * col);
      data[i + 2] += k * (m * (1 - col) + b * col);
    }
  }
}

/** How many blurred copies the variable blur blends between (0 = the sharp picture). */
const LEVELS = 4;

/**
 * Gaussian blur whose strength changes from pixel to pixel (lens blur by a map, tilt-shift): the picture is blurred at a few
 * strengths and each pixel takes the blend of the two that its map value lies between.
 * @param {Uint8ClampedArray} data RGBA bytes, changed in place
 * @param {number} w width
 * @param {number} h height
 * @param {Float32Array} map w*h values 0..1: 0 = sharp, 1 = the full radius
 * @param {number} radius the strongest blur's radius in px
 */
export function variableBlur(data, w, h, map, radius) {
  if (radius < 0.5) return;
  const n = w * h;
  // Premultiplied planes, so a transparent neighbour does not darken an edge.
  const planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    const a = data[i * 4 + 3] / 255;
    planes[0][i] = data[i * 4] * a; planes[1][i] = data[i * 4 + 1] * a; planes[2][i] = data[i * 4 + 2] * a; planes[3][i] = a;
  }
  // levels[k] = the planes blurred to radius * k / (LEVELS - 1), stored as 4 float planes each (k = 0 is the sharp ones).
  const levels = [planes];
  for (let k = 1; k < LEVELS; k++) {
    const sigma = (radius * k) / (LEVELS - 1);
    levels.push(planes.map((p) => blurEdge(p, w, h, sigma)));
  }
  for (let i = 0; i < n; i++) {
    const t = clamp(map[i], 0, 1) * (LEVELS - 1);
    const k = Math.min(LEVELS - 2, Math.floor(t)), f = t - k;
    const A = levels[k], B = levels[k + 1];
    const a = A[3][i] * (1 - f) + B[3][i] * f;
    const o = i * 4;
    if (a <= 1e-4) { data[o + 3] = 0; continue; }
    data[o] = (A[0][i] * (1 - f) + B[0][i] * f) / a;
    data[o + 1] = (A[1][i] * (1 - f) + B[1][i] * f) / a;
    data[o + 2] = (A[2][i] * (1 - f) + B[2][i] * f) / a;
    data[o + 3] = a * 255;
  }
}

/**
 * An even Gaussian blur of the whole picture (Photoshop's Filter > Blur > Gaussian Blur, live): unlike the lens blur its
 * layer mask cuts the result like any other layer's, instead of setting the strength.
 * @param {Uint8ClampedArray} data RGBA bytes, changed in place
 * @param {number} w width
 * @param {number} h height
 * @param {number} radius the blur's radius in px
 */
export function gaussian(data, w, h, radius) {
  if (radius < 0.5) return;
  const n = w * h;
  // Premultiplied, as in the variable blur, so a transparent neighbour does not darken an edge.
  const planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    const a = data[i * 4 + 3] / 255;
    planes[0][i] = data[i * 4] * a; planes[1][i] = data[i * 4 + 1] * a; planes[2][i] = data[i * 4 + 2] * a; planes[3][i] = a;
  }
  const [r, g, b, al] = planes.map((p) => blurEdge(p, w, h, radius));
  for (let i = 0; i < n; i++) {
    const a = al[i], o = i * 4;
    if (a <= 1e-4) { data[o + 3] = 0; continue; }
    data[o] = r[i] / a; data[o + 1] = g[i] / a; data[o + 2] = b[i] / a; data[o + 3] = a * 255;
  }
}

/**
 * The blur map of a tilt-shift: 0 inside a sharp band, rising to 1 outside it.
 * @param {number} w width
 * @param {number} h height
 * @param {{center: number, band: number, feather: number, angle: number}} p center = the band's middle across the picture (0-100 %); band = its width (% of the picture's height); feather = how far the blur takes to build up (% of the height); angle = tilt in degrees
 * @returns {Float32Array} w*h values 0..1
 */
export function tiltMap(w, h, p) {
  const map = new Float32Array(w * h);
  const ang = (p.angle * Math.PI) / 180, nx = -Math.sin(ang), ny = Math.cos(ang); // the band's normal
  const mid = (p.center / 100) * h;
  const cx = w / 2, cy = mid; // the band passes through (cx, mid)... relative to the picture's centre column
  const half = (p.band / 100) * h * 0.5, ramp = Math.max(1, (p.feather / 100) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.abs((x - cx) * nx + (y - cy) * ny);
      const t = clamp((d - half) / ramp, 0, 1);
      map[y * w + x] = t * t * (3 - 2 * t);
    }
  }
  return map;
}

/**
 * Runs one effect over RGBA bytes.
 * @param {Uint8ClampedArray} data RGBA bytes, changed in place
 * @param {number} w width
 * @param {number} h height
 * @param {Record<string, number|string>} fx clean settings ({@link cleanFx})
 * @param {{mask?: Uint8Array | Uint8ClampedArray, scale?: number}} [opts] `mask`: w*h values 0-255 for a blur driven by a map (none = even over the whole picture); `scale`: the picture is a smaller copy of the real one (1 = full size)
 */
export function applyFx(data, w, h, fx, opts = {}) {
  const scale = opts.scale ?? 1;
  const s = { ...fx };
  for (const k of PIXEL_PARAMS[fx.kind] ?? []) s[k] = fx[k] * scale;
  switch (fx.kind) {
    case "unsharp": unsharp(data, w, h, fx, scale); break;
    case "vignette": vignette(data, w, h, fx); break;
    case "grain": grain(data, w, h, fx, scale); break;
    case "lensblur": {
      const map = new Float32Array(w * h);
      if (opts.mask) for (let i = 0; i < map.length; i++) map[i] = opts.mask[i] / 255; else map.fill(1);
      variableBlur(data, w, h, map, s.radius);
      break;
    }
    case "tiltshift": variableBlur(data, w, h, tiltMap(w, h, fx), s.radius); break;
    case "blur": gaussian(data, w, h, s.radius); break;
    default: break;
  }
}

// ---------- the same effects in a worker (effects-worker.js), so a slider drag does not freeze the page ----------
let fxPool = null; // { worker, pending: Map<id, {resolve, fail}> }
let fxNextId = 1;
const fxLatest = new Map(); // layer -> id of its newest call

/**
 * The script the worker starts from. The editor page is sandboxed (it has no origin), where a browser starts only a CLASSIC
 * worker from a Blob URL (`new Worker(fileUrl)` throws), so the Blob imports effects-worker.js. Messages that arrive before
 * the import is done are kept and handed over after it; a failed import answers `{failed: true}`.
 * @param {string} url the address of effects-worker.js
 * @returns {string} the worker's source
 */
export function fxWorkerSource(url) {
  return `const q=[];onmessage=(e)=>q.push(e);import(${JSON.stringify(url)}).then(()=>{for(const e of q.splice(0))onmessage(e);},()=>postMessage({failed:true}));`;
}

function makeFxWorker() {
  const url = URL.createObjectURL(new Blob([fxWorkerSource(new URL("./effects-worker.js", import.meta.url).href)], { type: "text/javascript" }));
  try { return new Worker(url); } finally { setTimeout(() => URL.revokeObjectURL(url), 10_000); }
}

/** Forgets the shared worker (tests, or after it failed); calls still waiting run on the main thread. */
export function resetFxWorker() {
  const p = fxPool;
  fxPool = null;
  if (!p) return;
  try { p.worker.terminate?.(); } catch { /* already gone */ }
  const all = [...p.pending.values()];
  p.pending.clear();
  for (const j of all) j.fail();
}

function fxWorker(factory) {
  if (fxPool) return fxPool;
  const make = factory ?? (typeof Worker === "function" ? makeFxWorker : null);
  if (!make) return null;
  let worker;
  try { worker = make(); } catch { return null; }
  const pool = { worker, pending: new Map() };
  worker.onmessage = (ev) => {
    const m = ev.data;
    if (m?.failed) { if (fxPool === pool) resetFxWorker(); return; }
    const j = pool.pending.get(m?.id);
    if (!j) return;
    pool.pending.delete(m.id);
    if (m.error || !(m.buffer instanceof ArrayBuffer)) j.fail(); else j.resolve(m.buffer);
  };
  worker.onerror = () => { if (fxPool === pool) resetFxWorker(); };
  fxPool = pool;
  return pool;
}

/**
 * {@link applyFx} off the main thread when a Worker exists; the same pixels either way. Falls back to the main thread when there
 * is no Worker or it fails. A newer call with the same `opts.layer` cancels the older one (its answer is dropped).
 * @param {Uint8ClampedArray} data RGBA bytes, changed in place when the answer arrives
 * @param {number} w width
 * @param {number} h height
 * @param {Record<string, number|string>} fx clean settings
 * @param {{mask?: Uint8Array | Uint8ClampedArray, scale?: number, layer?: object, workerFactory?: () => any}} [opts] as {@link applyFx}; `layer`: key for cancelling; `workerFactory`: makes the worker (tests)
 * @returns {Promise<Uint8ClampedArray | null>} `data`, or null when a newer call for the same layer replaced this one
 */
export function applyFxAsync(data, w, h, fx, opts = {}) {
  const id = fxNextId++;
  const layer = opts.layer;
  if (layer) fxLatest.set(layer, id);
  const current = () => !layer || fxLatest.get(layer) === id;
  const finish = () => { if (layer && fxLatest.get(layer) === id) fxLatest.delete(layer); };
  const local = () => {
    if (!current()) return null;
    applyFx(data, w, h, fx, { mask: opts.mask, scale: opts.scale });
    finish();
    return data;
  };
  const pool = fxWorker(opts.workerFactory);
  if (!pool) return Promise.resolve(local());
  return new Promise((resolve) => {
    pool.pending.set(id, {
      resolve: (buffer) => {
        if (!current()) return resolve(null);
        data.set(new Uint8ClampedArray(buffer));
        finish();
        resolve(data);
      },
      fail: () => resolve(local()),
    });
    const copy = data.slice().buffer; // a copy goes over, so `data` survives a failed worker
    try {
      pool.worker.postMessage({ id, fx, w, h, buffer: copy, mask: opts.mask, scale: opts.scale ?? 1 }, [copy]);
    } catch {
      pool.pending.delete(id);
      resolve(local());
    }
  });
}
