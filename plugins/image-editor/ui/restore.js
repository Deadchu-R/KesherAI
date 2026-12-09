// Model-free restoring tools for the picture editor (Photoshop's Reduce Noise / Median, Affinity's Denoise, Lightroom's
// Auto straighten): denoise (median or bilateral) and auto-straighten (find the tilt from the picture's own edges, then
// rotate). Pure helpers (no page access, RGBA byte arrays in and out), tested on their own
// (packages/core/src/image-restore.test.ts). Nothing here loads a model.

import { TEXTURE_KIND, textureDenoiseBand, textureWorkerParts } from "./texture-denoise.js";

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** The kinds of this file the Adjustments list offers; each can only be applied (the result depends on the pixels). */
export const RESTORE_KINDS = ["denoise-median", "denoise-bilateral", "autostraighten"];
// The texture mode (texture-denoise.js) is a fourth worker kind, picked by the denoise panel's Texture mode switch
// (not from the Adjustments list), so it is not in RESTORE_KINDS.

/** The kinds that run in a Web Worker, band by band, with a live preview and Cancel (restore-run.js). */
export const WORKER_KINDS = ["denoise-median", "denoise-bilateral", TEXTURE_KIND];

/**
 * Mixes a filtered picture back with the original: `amount` 100 = the full filter, 0 = the original (only the colour
 * channels; the alpha channel is never changed).
 * @param {Uint8ClampedArray} src original  @param {Uint8ClampedArray} out filtered, same size (changed in place)
 * @param {number} k 0..1  @param {number} [from] index in `src` where `out` starts (a band of rows)
 */
function mixBack(src, out, k, from = 0) {
  if (k >= 1) return out;
  for (let i = 0; i < out.length; i += 4) for (let c = 0; c < 3; c++) out[i + c] = Math.round(src[from + i + c] + (out[i + c] - src[from + i + c]) * k);
  return out;
}

/**
 * Median filter: each colour of a pixel becomes the middle value of its neighbours' colours. Removes salt-and-pepper
 * specks and hot pixels and keeps hard edges. Edges of the picture use the nearest pixels (clamped). Alpha is kept.
 * @param {Uint8ClampedArray} data RGBA bytes  @param {number} w  @param {number} h
 * @param {number} [amount] the slider, 0-200: 100 = a 3x3 window, above 100 a 5x5 window, below 100 mixes the result back
 * @param {number} [y0] first row to work out (default 0)  @param {number} [y1] row after the last (default h): a band
 * @returns {Uint8ClampedArray} a new RGBA array of the rows y0..y1 (the whole picture by default)
 */
export function medianDenoise(data, w, h, amount = 100, y0 = 0, y1 = h) {
  const r = amount > 100 ? 2 : 1, side = 2 * r + 1, count = side * side, mid = count >> 1;
  const out = new Uint8ClampedArray((y1 - y0) * w * 4);
  const win = new Uint8Array(count);
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < w; x++) {
      const o = ((y - y0) * w + x) * 4, src = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        let n = 0;
        for (let dy = -r; dy <= r; dy++) {
          const row = clamp(y + dy, 0, h - 1) * w;
          for (let dx = -r; dx <= r; dx++) win[n++] = data[(row + clamp(x + dx, 0, w - 1)) * 4 + c];
        }
        // Insertion sort of at most 25 values: faster than a generic sort for so few.
        for (let i = 1; i < count; i++) { const v = win[i]; let j = i - 1; while (j >= 0 && win[j] > v) { win[j + 1] = win[j]; j--; } win[j + 1] = v; }
        out[o + c] = win[mid];
      }
      out[o + 3] = data[src + 3];
    }
  }
  return mixBack(data, out, clamp(amount, 0, 100) / 100, y0 * w * 4);
}

/**
 * Bilateral filter: each pixel becomes the average of its neighbours, weighted by how near they are AND how similar
 * their colour is, so grain and noise smooth out while edges stay sharp. Alpha is kept.
 * @param {Uint8ClampedArray} data RGBA bytes  @param {number} w  @param {number} h
 * @param {number} [amount] the slider, 0-200: how different two colours may be and still be averaged (sigma = 8 + 0.4 x
 *   amount, so 100 = about 48 of 255); the window is 5x5 (7x7 above 150); below 100 the result is mixed back
 * @param {number} [y0] first row to work out (default 0)  @param {number} [y1] row after the last (default h): a band
 * @returns {Uint8ClampedArray} a new RGBA array of the rows y0..y1 (the whole picture by default)
 */
export function bilateralDenoise(data, w, h, amount = 100, y0 = 0, y1 = h) {
  const r = amount > 150 ? 3 : 2, sigmaS = r, sigmaR = 8 + 0.4 * Math.max(0, amount);
  const out = new Uint8ClampedArray((y1 - y0) * w * 4);
  // The spatial weights are the same for every pixel; the colour weights come from a table of the colour distance.
  const side = 2 * r + 1, space = new Float32Array(side * side);
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) space[(dy + r) * side + dx + r] = Math.exp(-(dx * dx + dy * dy) / (2 * sigmaS * sigmaS));
  // Colour distance is the sum of the three channels' absolute differences (0..765).
  const range = new Float32Array(766);
  for (let d = 0; d < 766; d++) range[d] = Math.exp(-((d / 3) * (d / 3)) / (2 * sigmaR * sigmaR));
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < w; x++) {
      const src = (y * w + x) * 4, o = ((y - y0) * w + x) * 4, r0 = data[src], g0 = data[src + 1], b0 = data[src + 2];
      let sr = 0, sg = 0, sb = 0, sw = 0;
      for (let dy = -r; dy <= r; dy++) {
        const row = clamp(y + dy, 0, h - 1) * w;
        for (let dx = -r; dx <= r; dx++) {
          const p = (row + clamp(x + dx, 0, w - 1)) * 4;
          const wt = space[(dy + r) * side + dx + r] * range[Math.abs(data[p] - r0) + Math.abs(data[p + 1] - g0) + Math.abs(data[p + 2] - b0)];
          sr += data[p] * wt; sg += data[p + 1] * wt; sb += data[p + 2] * wt; sw += wt;
        }
      }
      out[o] = Math.round(sr / sw); out[o + 1] = Math.round(sg / sw); out[o + 2] = Math.round(sb / sw); out[o + 3] = data[src + 3];
    }
  }
  return mixBack(data, out, clamp(amount, 0, 100) / 100, y0 * w * 4);
}

/**
 * How much the picture must be zoomed after turning it by `deg` so that no empty corner shows inside the same frame
 * (the crop Photoshop's straighten makes, kept at the original size here).
 * @param {number} w  @param {number} h  @param {number} deg
 */
export function coverScale(w, h, deg) {
  const a = Math.abs(deg) * Math.PI / 180;
  return Math.cos(a) + Math.sin(a) * Math.max(w / h, h / w);
}

/**
 * Turns the picture by `deg` degrees clockwise around its centre and zooms it just enough that the frame stays full
 * (no empty corners), same size out. Bilinear, with colour weighted by alpha so transparent pixels do not bleed in.
 * @param {Uint8ClampedArray} data RGBA bytes  @param {number} w  @param {number} h  @param {number} deg
 * @returns {Uint8ClampedArray} a new RGBA array
 */
export function rotateStraight(data, w, h, deg) {
  const out = new Uint8ClampedArray(data.length);
  const a = deg * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), s = coverScale(w, h, deg);
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Inverse map: where in the source does this output pixel come from (turn back by -deg, shrink by the zoom).
      const dx = (x - cx) / s, dy = (y - cy) / s;
      const sx = cx + dx * cos + dy * sin, sy = cy - dx * sin + dy * cos;
      const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      let r = 0, g = 0, b = 0, al = 0;
      for (let k = 0; k < 4; k++) {
        const px = clamp(x0 + (k & 1), 0, w - 1), py = clamp(y0 + (k >> 1), 0, h - 1);
        const wt = ((k & 1) ? fx : 1 - fx) * ((k >> 1) ? fy : 1 - fy), p = (py * w + px) * 4, wa = wt * data[p + 3];
        r += data[p] * wa; g += data[p + 1] * wa; b += data[p + 2] * wa; al += wa;
      }
      const o = (y * w + x) * 4;
      if (al > 0) { out[o] = Math.round(r / al); out[o + 1] = Math.round(g / al); out[o + 2] = Math.round(b / al); }
      out[o + 3] = Math.round(al);
    }
  }
  return out;
}

/**
 * Finds the tilt of the picture from its edges (a projection profile, as document-scanning and photo tools do):
 * the picture is shrunk to at most `size` pixels, strong edges are found with a Sobel filter, and for each candidate
 * turn the edges are projected on the vertical axis (for mostly-horizontal edges) or the horizontal axis (for
 * mostly-vertical ones); the turn that piles the edges into the fewest, sharpest lines (largest sum of squared bin
 * counts) is the one that makes the lines straight. A coarse search over the whole range, then a fine one around it.
 * @param {Uint8ClampedArray} data RGBA bytes  @param {number} w  @param {number} h
 * @param {{maxDeg?: number, size?: number}} [opt] `maxDeg` the largest turn looked for (default 15), `size` the working width/height (default 400)
 * @returns {{deg: number, confidence: number}} `deg` to turn clockwise to straighten (0 when no clear lines were found);
 *   `confidence` is how much sharper the best turn is than no turn (1 = no better; below 1.05 `deg` is 0)
 */
export function detectSkew(data, w, h, opt = {}) {
  const maxDeg = opt.maxDeg ?? 15, size = opt.size ?? 400;
  const f = Math.max(1, Math.max(w, h) / size), sw = Math.max(3, Math.round(w / f)), sh = Math.max(3, Math.round(h / f));
  // Grey, shrunk by box averaging (so noise does not make edges).
  const grey = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    const y0 = Math.floor(y * h / sh), y1 = Math.max(y0 + 1, Math.floor((y + 1) * h / sh));
    for (let x = 0; x < sw; x++) {
      const x0 = Math.floor(x * w / sw), x1 = Math.max(x0 + 1, Math.floor((x + 1) * w / sw));
      let sum = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const p = (yy * w + xx) * 4; sum += (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) * (data[p + 3] / 255); n++; }
      grey[y * sw + x] = sum / n;
    }
  }
  // Sobel gradients; keep the strongest 8% of pixels (and at least some contrast) as edge points.
  const mags = [];
  const gx = new Float32Array(sw * sh), gy = new Float32Array(sw * sh);
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      const i = y * sw + x;
      const a = grey[i - sw - 1], b = grey[i - sw], c = grey[i - sw + 1], d = grey[i - 1], e = grey[i + 1], g = grey[i + sw - 1], hh = grey[i + sw], j = grey[i + sw + 1];
      gx[i] = (c + 2 * e + j) - (a + 2 * d + g);
      gy[i] = (g + 2 * hh + j) - (a + 2 * b + c);
      mags.push(Math.hypot(gx[i], gy[i]));
    }
  }
  if (mags.length === 0) return { deg: 0, confidence: 1 };
  const sorted = Float32Array.from(mags).sort();
  const thr = Math.max(40, sorted[Math.floor(sorted.length * 0.92)]);
  /** Edge points as centred coordinates; `horiz` is true when the edge runs mostly horizontally. */
  const px = [], py = [], horiz = [];
  for (let y = 1; y < sh - 1; y++) for (let x = 1; x < sw - 1; x++) {
    const i = y * sw + x;
    if (Math.hypot(gx[i], gy[i]) < thr) continue;
    px.push(x - sw / 2); py.push(y - sh / 2); horiz.push(Math.abs(gy[i]) >= Math.abs(gx[i]));
  }
  if (px.length < 30) return { deg: 0, confidence: 1 };
  const span = Math.ceil(Math.hypot(sw, sh)) + 2, bins = new Uint32Array(span * 2);
  /** The sharpness score of turning the picture by `deg` clockwise. */
  const score = (deg) => {
    const a = deg * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
    bins.fill(0);
    for (let i = 0; i < px.length; i++) {
      // Turning clockwise (canvas y points down): x' = x cos - y sin, y' = x sin + y cos. A horizontal line is straight
      // when all its points share y'; a vertical one when they share x'.
      const v = horiz[i] ? px[i] * sin + py[i] * cos : px[i] * cos - py[i] * sin;
      bins[(horiz[i] ? 0 : span) + Math.round(v) + (span >> 1)]++;
    }
    let s = 0;
    for (let i = 0; i < bins.length; i++) s += bins[i] * bins[i];
    return s;
  };
  const base = score(0);
  let best = 0, bestScore = base;
  for (let d = -maxDeg; d <= maxDeg + 1e-9; d += 0.25) { const s = score(d); if (s > bestScore) { bestScore = s; best = d; } }
  const lo = best - 0.25, hi = best + 0.25;
  for (let d = lo; d <= hi + 1e-9; d += 0.05) { const s = score(d); if (s > bestScore) { bestScore = s; best = d; } }
  const confidence = base > 0 ? bestScore / base : 1;
  if (confidence < 1.05) return { deg: 0, confidence };
  return { deg: Math.round(clamp(best, -maxDeg, maxDeg) * 100) / 100, confidence };
}

/**
 * One band of a denoise: the rows y0..y1 of the picture, so a big picture can be done in slices (progress, Cancel, and
 * the page painting between slices). The same maths as the whole-picture call, so slices put together equal it.
 * @param {string} kind one of WORKER_KINDS  @param {Uint8ClampedArray} data the whole RGBA picture  @param {number} w  @param {number} h
 * @param {number} amount the slider  @param {number} y0 first row  @param {number} y1 row after the last
 * @param {{ map?: string, tileable?: boolean }} [opt] texture mode only: the map type and wrap-around (texture-denoise.js)
 * @returns {Uint8ClampedArray} RGBA bytes of the rows y0..y1
 */
export function denoiseBand(kind, data, w, h, amount, y0, y1, opt) {
  if (kind === "denoise-texture") return textureDenoiseBand(data, w, h, amount, y0, y1, opt);
  return kind === "denoise-median" ? medianDenoise(data, w, h, amount, y0, y1) : bilateralDenoise(data, w, h, amount, y0, y1);
}

/**
 * The source text of a classic Web Worker that runs denoiseBand. The page is sandboxed (no origin, no connections), so a
 * worker cannot be loaded by address; it is built from these very functions' own text instead, and the page's policy
 * allows blob: workers. Message in: `{ id, kind, buf, w, h, amount, y0, y1, band, opt }` (buf = the RGBA bytes, handed over);
 * messages out: `{ id, y0, y1, buf }` per finished band (handed over), then `{ id, done: true }`; a failure is `{ id, error }`.
 * @returns {string}
 */
export function workerSource() {
  return [
    `const clamp = ${clamp.toString()};`,
    mixBack.toString(), medianDenoise.toString(), bilateralDenoise.toString(), textureWorkerParts(), denoiseBand.toString(),
    `self.onmessage = (e) => {
  const m = e.data;
  try {
    if (!(m.buf instanceof ArrayBuffer) || m.buf.byteLength !== m.w * m.h * 4) throw new Error("bad picture");
    const data = new Uint8ClampedArray(m.buf);
    for (let y = m.y0; y < m.y1; y += m.band) {
      const end = Math.min(m.y1, y + m.band);
      const out = denoiseBand(m.kind, data, m.w, m.h, m.amount, y, end, m.opt);
      self.postMessage({ id: m.id, y0: y, y1: end, buf: out.buffer }, [out.buffer]);
    }
    self.postMessage({ id: m.id, done: true });
  } catch (err) {
    self.postMessage({ id: m.id, error: String((err && err.message) || err) });
  }
};`,
  ].join("\n");
}
