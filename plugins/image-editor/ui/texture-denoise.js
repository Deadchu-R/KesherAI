// Texture mode for the picture editor's denoise: made for material textures (albedo, normal, roughness, height, AO,
// channel-packed maps), the way Substance / Quixel / Blender denoise them: the picture is treated as a TILE (the right
// edge continues into the left one, the bottom into the top) so no seam appears when it repeats, detail is kept (only
// small differences count as noise), and every kind of map is handled by what it means:
//   albedo    colour: luma and chroma are separated, chroma is smoothed harder than luma, so the colour stays true;
//   normal    a direction: neighbours are weighed by the ANGLE between them, the vectors are averaged and then made unit
//             length again (a flat normal is never blurred towards zero length, so the lighting stays right);
//   roughness / height / ao   one value per pixel (grey): smoothed without moving the edges between regions;
//   packed    three maps in the three channels (for example AO, roughness, metal): each channel alone.
// Pure helpers (no page access, RGBA byte arrays in and out), tested in packages/core/src/texture-denoise.test.ts.
// No model, no dependency. The functions below are plain top-level functions that only call each other, because
// restore.js builds the Web Worker from their text (see `textureWorkerParts`).

/** The map types the texture mode knows (the picker in the denoise panel and the chat tool use this list). */
export const TEXTURE_MAPS = ["albedo", "normal", "roughness", "height", "ao", "packed"];

/** The kind name the denoise worker and the panel use for the texture mode. */
export const TEXTURE_KIND = "denoise-texture";

/** The widest window texture denoise reads: its radius, so a preview piece needs this many extra pixels around it. */
export const TEXTURE_RADIUS = 3;

/**
 * Index of a neighbour: wrapped around when the picture is a tile, held at the nearest edge pixel otherwise.
 * @param {number} i the wanted index (may be below 0 or past the end)  @param {number} n the size  @param {boolean} tile wrap around
 * @returns {number} an index inside 0..n-1
 */
function texWrap(i, n, tile) {
  if (tile) { i %= n; return i < 0 ? i + n : i; }
  return i < 0 ? 0 : i >= n ? n - 1 : i;
}

/**
 * The distance weights of a (2r+1)^2 window: a Gaussian with sigma = r, the same for every pixel.
 * @param {number} r the radius  @returns {Float32Array}
 */
function texSpace(r) {
  const side = 2 * r + 1, out = new Float32Array(side * side);
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) out[(dy + r) * side + dx + r] = Math.exp(-(dx * dx + dy * dy) / (2 * r * r));
  return out;
}

/**
 * A table of exp(-x / (2 sigma^2)) for x = squared distance in steps of `step`, so no exp() runs per neighbour.
 * @param {number} sigma  @param {number} step the squared distance one entry stands for  @param {number} size entries
 * @returns {Float32Array}
 */
function texTable(sigma, step, size) {
  const t = new Float32Array(size);
  for (let i = 0; i < size; i++) t[i] = Math.exp(-(i * step) / (2 * sigma * sigma));
  return t;
}

/**
 * Albedo (colour). Luma (Y) and chroma (Cb, Cr) are smoothed apart: chroma noise is the ugly kind and costs no detail,
 * so chroma uses a looser range (2x) than luma. A bilateral weight keeps colour edges. Detail is kept: a difference
 * between the pixel and its smoothed value that is clearly bigger than noise (3x the noise level) is put back.
 * @param {Uint8ClampedArray} data RGBA  @param {number} w  @param {number} h  @param {number} amount 0..200
 * @param {number} y0 first row  @param {number} y1 row after the last  @param {boolean} tile wrap around
 * @param {Uint8ClampedArray} out RGBA of the rows y0..y1 (written)
 */
function texAlbedo(data, w, h, amount, y0, y1, tile, out) {
  const r = amount > 150 ? 3 : 2, side = 2 * r + 1, space = texSpace(r);
  const sigma = 2 + 0.1 * Math.max(0, amount);
  const lumaW = texTable(sigma, 16, 12200), chromaW = texTable(sigma * 2, 16, 12200);
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4, R = data[p], G = data[p + 1], B = data[p + 2];
      const Y = 0.299 * R + 0.587 * G + 0.114 * B, cb = B - Y, cr = R - Y;
      let sy = 0, swl = 0, scb = 0, scr = 0, swc = 0;
      for (let dy = -r; dy <= r; dy++) {
        const row = texWrap(y + dy, h, tile) * w;
        for (let dx = -r; dx <= r; dx++) {
          const q = (row + texWrap(x + dx, w, tile)) * 4, qr = data[q], qg = data[q + 1], qb = data[q + 2];
          const qy = 0.299 * qr + 0.587 * qg + 0.114 * qb, dY = qy - Y, dB = qb - qy - cb, dR = qr - qy - cr;
          const k = ((dY * dY + dB * dB + dR * dR) * 0.0625) | 0, s = space[(dy + r) * side + dx + r];
          const wl = s * lumaW[k < 12200 ? k : 12199], wc = s * chromaW[k < 12200 ? k : 12199];
          sy += qy * wl; swl += wl; scb += (qb - qy) * wc; scr += (qr - qy) * wc; swc += wc;
        }
      }
      const base = sy / swl, res = Y - base, g = Math.min(1, Math.abs(res) / (3 * sigma));
      const y2 = base + res * g * g, cb2 = scb / swc, cr2 = scr / swc;
      const o = ((y - y0) * w + x) * 4;
      const r2 = y2 + cr2, b2 = y2 + cb2;
      out[o] = r2; out[o + 1] = (y2 - 0.299 * r2 - 0.114 * b2) / 0.587; out[o + 2] = b2; out[o + 3] = data[p + 3];
    }
  }
}

/**
 * One value per pixel (roughness, height, AO), or the three channels of a packed map each on its own: a bilateral
 * smoothing of one channel, so values inside a region even out and the step between two regions stays a step.
 * Detail is kept as in texAlbedo. A grey map (channels equal) stays grey: the three channels are worked as one.
 * @param {Uint8ClampedArray} data RGBA  @param {number} w  @param {number} h  @param {number} amount 0..200
 * @param {number} y0  @param {number} y1  @param {boolean} tile  @param {Uint8ClampedArray} out
 * @param {boolean} packed work R, G and B each on its own (otherwise the grey value, written to all three)
 */
function texSingle(data, w, h, amount, y0, y1, tile, out, packed) {
  const r = amount > 150 ? 3 : 2, side = 2 * r + 1, space = texSpace(r);
  const sigma = 1.5 + 0.1 * Math.max(0, amount);
  const range = texTable(sigma, 16, 4100); // squared difference 0..65025 in steps of 16
  const chans = packed ? 3 : 1;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4, o = ((y - y0) * w + x) * 4;
      for (let c = 0; c < chans; c++) {
        // For a grey map the value is the channel itself (R); the other channels are copied from the result below.
        const v = data[p + c];
        let s = 0, sw = 0;
        for (let dy = -r; dy <= r; dy++) {
          const row = texWrap(y + dy, h, tile) * w;
          for (let dx = -r; dx <= r; dx++) {
            const q = data[(row + texWrap(x + dx, w, tile)) * 4 + c], d = q - v;
            const k = (d * d * 0.0625) | 0, wt = space[(dy + r) * side + dx + r] * range[k < 4100 ? k : 4099];
            s += q * wt; sw += wt;
          }
        }
        const base = s / sw, res = v - base, g = Math.min(1, Math.abs(res) / (3 * sigma));
        out[o + c] = base + res * g * g;
      }
      if (!packed) { out[o + 1] = out[o]; out[o + 2] = out[o]; }
      out[o + 3] = data[p + 3];
    }
  }
}

/**
 * Normal map: each pixel is a direction (r, g, b = x, y, z mapped from 0..255 to -1..1). Neighbours count by how close
 * their direction is (the angle), the unit vectors are summed and the sum is made unit length again, so the result is
 * always a real normal. A vector sum can come out very short (opposite directions): then the flat normal (0, 0, 1) is
 * used, never zero. Detail is kept: a pixel whose direction differs from its smoothed one by far more than noise is
 * pulled back towards its own direction.
 * @param {Uint8ClampedArray} data RGBA  @param {number} w  @param {number} h  @param {number} amount 0..200
 * @param {number} y0  @param {number} y1  @param {boolean} tile  @param {Uint8ClampedArray} out
 */
function texNormal(data, w, h, amount, y0, y1, tile, out) {
  const r = amount > 150 ? 3 : 2, side = 2 * r + 1, space = texSpace(r);
  // tol = how far (1 - cos angle) two directions may be and still count as the same surface: 6 + 0.2 x amount degrees.
  const deg = (6 + 0.2 * Math.max(0, amount)) * Math.PI / 180, tol = Math.max(1e-4, 1 - Math.cos(deg));
  // 1 - dot is 0..2; table entry i stands for (1 - dot) = i / 512.
  const tab = new Float32Array(1025);
  for (let i = 0; i < tab.length; i++) tab[i] = Math.exp(-(i / 512) / tol);
  const K = 1 / 127.5;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      let cx = data[p] * K - 1, cy = data[p + 1] * K - 1, cz = data[p + 2] * K - 1, cl = Math.hypot(cx, cy, cz);
      if (cl < 1e-6) { cx = 0; cy = 0; cz = 1; } else { cx /= cl; cy /= cl; cz /= cl; }
      let sx = 0, sy = 0, sz = 0;
      for (let dy = -r; dy <= r; dy++) {
        const row = texWrap(y + dy, h, tile) * w;
        for (let dx = -r; dx <= r; dx++) {
          const q = (row + texWrap(x + dx, w, tile)) * 4;
          let nx = data[q] * K - 1, ny = data[q + 1] * K - 1, nz = data[q + 2] * K - 1;
          const nl = Math.hypot(nx, ny, nz);
          if (nl < 1e-6) { nx = 0; ny = 0; nz = 1; } else { nx /= nl; ny /= nl; nz /= nl; }
          const k = ((1 - (nx * cx + ny * cy + nz * cz)) * 512) | 0, wt = space[(dy + r) * side + dx + r] * tab[k < 1024 ? (k < 0 ? 0 : k) : 1024];
          sx += nx * wt; sy += ny * wt; sz += nz * wt;
        }
      }
      let bl = Math.hypot(sx, sy, sz);
      if (bl < 1e-6) { sx = 0; sy = 0; sz = 1; bl = 1; }
      sx /= bl; sy /= bl; sz /= bl;
      // Keep detail: how far the pixel's own direction is from the smoothed one, against the noise tolerance.
      const miss = Math.max(0, 1 - (sx * cx + sy * cy + sz * cz)), g = Math.min(1, miss / (3 * tol)), keep = g * g;
      let ex = sx + (cx - sx) * keep, ey = sy + (cy - sy) * keep, ez = sz + (cz - sz) * keep, el = Math.hypot(ex, ey, ez);
      if (el < 1e-6) { ex = 0; ey = 0; ez = 1; el = 1; }
      const o = ((y - y0) * w + x) * 4;
      out[o] = Math.round((ex / el + 1) * 127.5); out[o + 1] = Math.round((ey / el + 1) * 127.5); out[o + 2] = Math.round((ez / el + 1) * 127.5);
      out[o + 3] = data[p + 3];
    }
  }
}

/**
 * Mixes the result back with the original like the other denoise kinds: `amount` 100 = the full filter, 0 = the
 * original (colour channels only). For a normal map the mix is NOT linear in the bytes (that would shorten the vector),
 * so the caller does it before encoding: here amount < 100 only scales the sigma (done inside each map function by
 * the `amount` itself), and this function is used for the non-normal maps only.
 * @param {Uint8ClampedArray} src the whole original  @param {Uint8ClampedArray} out the band (changed)  @param {number} k 0..1
 * @param {number} from index in `src` where `out` starts
 */
function texMix(src, out, k, from) {
  if (k >= 1) return;
  for (let i = 0; i < out.length; i += 4) for (let c = 0; c < 3; c++) out[i + c] = src[from + i + c] + (out[i + c] - src[from + i + c]) * k;
}

/**
 * One band of the texture denoise: the rows y0..y1 of the picture (so a big picture can be worked in slices, in the
 * worker, with progress). The same maths as the whole-picture call, so slices put together equal it.
 * @param {Uint8ClampedArray} data the whole RGBA picture  @param {number} w  @param {number} h
 * @param {number} amount the slider, 0-200: how different two values may be and still be averaged (more = smoother);
 *   above 150 the window is 7x7 instead of 5x5; below 100 the result is mixed back with the original
 * @param {number} y0 first row  @param {number} y1 row after the last
 * @param {{ map?: string, tileable?: boolean }} [opt] `map` one of TEXTURE_MAPS (default "albedo"); `tileable` (default
 *   true) treats the picture as a repeating tile: the neighbours of an edge pixel come from the opposite edge
 * @returns {Uint8ClampedArray} RGBA bytes of the rows y0..y1
 */
export function textureDenoiseBand(data, w, h, amount, y0, y1, opt) {
  const map = (opt && opt.map) || "albedo", tile = !opt || opt.tileable !== false;
  const out = new Uint8ClampedArray((y1 - y0) * w * 4);
  // The work is done in floats and rounded once at the end (a clamped byte array would round after every step).
  const f = new Float32Array((y1 - y0) * w * 4);
  if (map === "normal") {
    const a = Math.max(0, amount), k = Math.min(100, a) / 100;
    const sharp = new Uint8ClampedArray(f.length);
    texNormal(data, w, h, a, y0, y1, tile, sharp);
    if (k >= 1) return sharp;
    // Below 100: the mix is done on directions, never on the bytes, and the sum is made unit length again.
    const K = 1 / 127.5, from = y0 * w * 4;
    for (let i = 0; i < sharp.length; i += 4) {
      let ox = data[from + i] * K - 1, oy = data[from + i + 1] * K - 1, oz = data[from + i + 2] * K - 1;
      const ol = Math.hypot(ox, oy, oz) || 1; ox /= ol; oy /= ol; oz /= ol;
      let mx = ox + (sharp[i] * K - 1 - ox) * k, my = oy + (sharp[i + 1] * K - 1 - oy) * k, mz = oz + (sharp[i + 2] * K - 1 - oz) * k, ml = Math.hypot(mx, my, mz);
      if (ml < 1e-6) { mx = 0; my = 0; mz = 1; ml = 1; }
      out[i] = Math.round((mx / ml + 1) * 127.5); out[i + 1] = Math.round((my / ml + 1) * 127.5); out[i + 2] = Math.round((mz / ml + 1) * 127.5); out[i + 3] = sharp[i + 3];
    }
    return out;
  }
  if (map === "albedo") texAlbedo(data, w, h, amount, y0, y1, tile, f);
  else texSingle(data, w, h, amount, y0, y1, tile, f, map === "packed");
  texMix(data, f, Math.min(100, Math.max(0, amount)) / 100, y0 * w * 4);
  for (let i = 0; i < f.length; i++) out[i] = Math.round(f[i]);
  return out;
}

/**
 * The texture denoise of a whole picture.
 * @param {Uint8ClampedArray} data RGBA bytes  @param {number} w  @param {number} h  @param {number} [amount] the slider, 0-200 (default 100)
 * @param {{ map?: string, tileable?: boolean }} [opt] see {@link textureDenoiseBand}
 * @returns {Uint8ClampedArray} a new RGBA array
 */
export function textureDenoise(data, w, h, amount = 100, opt) {
  return textureDenoiseBand(data, w, h, amount, 0, h, opt);
}

/**
 * The source text of the functions the Web Worker needs to run textureDenoiseBand (restore.js adds it to the worker).
 * @returns {string}
 */
export function textureWorkerParts() {
  return [texWrap, texSpace, texTable, texAlbedo, texSingle, texNormal, texMix, textureDenoiseBand].map((fn) => fn.toString()).join("\n");
}
