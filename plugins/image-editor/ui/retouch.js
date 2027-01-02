// Retouching for the image editor: Clone Stamp, Healing Brush and Spot Healing (Photoshop's S, J; Affinity's Clone and
// Inpaint brushes). Pure logic on plain RGBA byte arrays, so it is tested without a browser and the `heal_image` chat
// tool runs the very same code. The editor hands these functions small patches (a dab's box), never a whole picture.
//
// Clone copies pixels from a source place. Heal copies the TEXTURE of the source but keeps the COLOUR and light of the
// place it lands on: it solves a Poisson equation (the source's gradients inside the disc, the destination's own pixels
// on its rim), the same idea as Photoshop's healing brush and Affinity's, so the patch has no visible edge.

/** Most pixels (radius) one dab or spot may have; keeps a dab fast on a phone. */
export const MAX_RADIUS = 200;

const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

/**
 * Clone Stamp for one dab: inside a disc, the destination moves towards the source patch (soft edge from `hardness`).
 *
 * @param dst - RGBA bytes of the destination patch (changed in place), pw*ph*4.
 * @param src - RGBA bytes of the source patch, the same size and aligned with `dst` (the editor cuts it at the source place).
 * @param pw - Patch width.
 * @param ph - Patch height.
 * @param cx - The disc's centre x in the patch.
 * @param cy - The disc's centre y in the patch.
 * @param r - Radius in pixels.
 * @param hardness - 0 (all soft) to 1 (hard edge).
 * @param opacity - 0 to 1, how much of the source shows at the centre.
 */
export function cloneDab(dst, src, pw, ph, cx, cy, r, hardness = 0.5, opacity = 1) {
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(pw - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(ph - 1, Math.ceil(cy + r));
  const solid = Math.max(0, Math.min(0.99, hardness));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - cx, y - cy) / r;
      if (d >= 1) continue;
      const k = opacity * (d <= solid ? 1 : 1 - (d - solid) / (1 - solid));
      const i = (y * pw + x) * 4;
      for (let c = 0; c < 4; c++) dst[i + c] += (src[i + c] - dst[i + c]) * k;
    }
  }
}

/**
 * Healing Brush for one disc: the source's texture, the destination's colour and light. Changes the red, green and blue
 * of `dst` inside the disc (the alpha stays), and nothing outside it.
 *
 * @param dst - RGBA bytes of the destination patch (changed in place), pw*ph*4. Keep a border of at least 2 px round the disc.
 * @param src - RGBA bytes of the source patch, the same size and aligned with `dst`.
 * @param pw - Patch width.
 * @param ph - Patch height.
 * @param cx - The disc's centre x in the patch.
 * @param cy - The disc's centre y in the patch.
 * @param r - Radius in pixels (up to {@link MAX_RADIUS}).
 * @param options - `alpha`: true heals the alpha channel too (texture of the source's alpha, level and rim of the
 *   destination's) and does the colour math on alpha-weighted (premultiplied) values, so a fully transparent source pixel
 *   brings no hidden colour. False (the default) is the RGB-only behaviour; on a fully opaque picture both agree.
 * @returns The number of pixels healed.
 */
export function healDisc(dst, src, pw, ph, cx, cy, r, options = {}) {
  r = Math.min(MAX_RADIUS, r);
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(pw - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(ph - 1, Math.ceil(cy + r));
  const index = new Int32Array(pw * ph).fill(-1);
  const pix = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) { index[y * pw + x] = pix.length; pix.push(y * pw + x); }
  const n = pix.length;
  if (!n) return 0;
  const N = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  const f = new Float64Array(n), rhs = new Float64Array(n), diag = new Uint8Array(n);
  const nbr = new Int32Array(n * 4).fill(-1); // neighbour inside the disc (its index), else -1
  const withAlpha = options.alpha === true;
  // The planes the solver reads: the bytes themselves, or (alpha mode) colour weighted by its alpha.
  let S = src, D = dst;
  if (withAlpha) {
    S = new Float64Array(src.length); D = new Float64Array(dst.length);
    for (let i = 0; i < src.length; i += 4) {
      for (let c = 0; c < 3; c++) { S[i + c] = (src[i + c] * src[i + 3]) / 255; D[i + c] = (dst[i + c] * dst[i + 3]) / 255; }
      S[i + 3] = src[i + 3]; D[i + 3] = dst[i + 3];
    }
  }
  const out = withAlpha ? new Float64Array(n * 4) : null;
  for (let c = 0; c < (withAlpha ? 4 : 3); c++) {
    // The right-hand side: the source's gradients, plus the destination's pixels just outside the disc.
    let off = 0, offN = 0;
    for (let k = 0; k < n; k++) {
      const p = pix[k], x = p % pw, y = (p - x) / pw;
      let b = 0, cnt = 0;
      const gp = S[p * 4 + c];
      for (let j = 0; j < 4; j++) {
        const qx = x + N[j][0], qy = y + N[j][1];
        if (qx < 0 || qy < 0 || qx >= pw || qy >= ph) { nbr[k * 4 + j] = -1; continue; }
        cnt++;
        const q = qy * pw + qx;
        b += gp - S[q * 4 + c];
        if (index[q] >= 0) nbr[k * 4 + j] = index[q];
        else { nbr[k * 4 + j] = -1; b += D[q * 4 + c]; off += D[q * 4 + c] - S[q * 4 + c]; offN++; }
      }
      diag[k] = cnt;
      rhs[k] = b;
    }
    // Start from the source with the rim's average colour difference added: close to the answer already.
    const shift = offN ? off / offN : 0;
    for (let k = 0; k < n; k++) f[k] = S[pix[k] * 4 + c] + shift;
    // Gauss-Seidel with over-relaxation until the change is under a twentieth of a level.
    const maxIter = Math.min(500, 60 + Math.round(r * 8)), w = 1.75;
    for (let it = 0; it < maxIter; it++) {
      let delta = 0;
      for (let k = 0; k < n; k++) {
        let s = rhs[k];
        for (let j = 0; j < 4; j++) { const q = nbr[k * 4 + j]; if (q >= 0) s += f[q]; }
        const next = f[k] + w * (s / diag[k] - f[k]);
        delta = Math.max(delta, Math.abs(next - f[k]));
        f[k] = next;
      }
      if (delta < 0.05) break;
    }
    if (withAlpha) for (let k = 0; k < n; k++) out[k * 4 + c] = f[k];
    else for (let k = 0; k < n; k++) dst[pix[k] * 4 + c] = clamp255(Math.round(f[k]));
  }
  if (withAlpha) {
    for (let k = 0; k < n; k++) {
      const a = clamp255(Math.round(out[k * 4 + 3])), o = pix[k] * 4;
      dst[o + 3] = a;
      // Back from alpha-weighted to plain colour; where nothing is visible the colour is left as it was.
      if (a > 0) for (let c = 0; c < 3; c++) dst[o + c] = clamp255(Math.round((out[k * 4 + c] * 255) / a));
    }
  }
  return n;
}

/**
 * Finds where to copy texture from for a spot: the nearby place whose surroundings look most like the spot's own, so
 * the heal blends. Tries 16 directions at three distances; a candidate must lie fully inside the picture.
 *
 * @param data - RGBA bytes of the picture (or a window of it), w*h*4.
 * @param w - Width.
 * @param h - Height.
 * @param cx - The spot's centre x.
 * @param cy - The spot's centre y.
 * @param r - The spot's radius.
 * @returns The offset to add to the spot to reach the source, or null when no candidate fits.
 */
export function pickSource(data, w, h, cx, cy, r) {
  const outer = r * 1.5 + 1;
  const ring = [];
  for (let y = Math.floor(-outer); y <= Math.ceil(outer); y++) for (let x = Math.floor(-outer); x <= Math.ceil(outer); x++) {
    const d = Math.hypot(x, y);
    if (d > r + 1 && d <= outer) ring.push([x, y]);
  }
  const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h;
  let best = null, bestScore = Infinity;
  for (const dist of [2.6, 3.6, 5]) {
    for (let a = 0; a < 16; a++) {
      const dx = Math.round(Math.cos((a * Math.PI) / 8) * dist * r), dy = Math.round(Math.sin((a * Math.PI) / 8) * dist * r);
      const sx = Math.round(cx) + dx, sy = Math.round(cy) + dy;
      if (!inside(sx - outer, sy - outer) || !inside(sx + outer, sy + outer)) continue;
      let ssd = 0, n = 0;
      for (const [x, y] of ring) {
        const px = Math.round(cx) + x, py = Math.round(cy) + y;
        if (!inside(px, py)) continue;
        const i = (py * w + px) * 4, j = ((sy + y) * w + (sx + x)) * 4;
        ssd += (data[i] - data[j]) ** 2 + (data[i + 1] - data[j + 1]) ** 2 + (data[i + 2] - data[j + 2]) ** 2;
        n++;
      }
      if (!n) continue;
      // A little weight for a calm source (no second blemish in it): the variance of its brightness.
      let m = 0, m2 = 0, c = 0;
      for (let y = -r; y <= r; y += 2) for (let x = -r; x <= r; x += 2) {
        if (x * x + y * y > r * r) continue;
        const j = ((sy + Math.round(y)) * w + sx + Math.round(x)) * 4, v = data[j] + data[j + 1] + data[j + 2];
        m += v; m2 += v * v; c++;
      }
      const variance = c ? m2 / c - (m / c) ** 2 : 0;
      const score = ssd / n + 0.15 * variance / 3;
      if (score < bestScore) { bestScore = score; best = { dx, dy }; }
    }
  }
  return best;
}

/**
 * Spot Healing: heals the disc at (cx, cy) from the best nearby source, with no source chosen by the user.
 *
 * @param data - RGBA bytes of the picture (or a window of it that holds the spot with room of 6 radii round it), changed in place.
 * @param w - Width.
 * @param h - Height.
 * @param cx - The spot's centre x.
 * @param cy - The spot's centre y.
 * @param r - The spot's radius (1 to {@link MAX_RADIUS}).
 * @param options - Passed to {@link healDisc} (`alpha`: heal the alpha channel too).
 * @returns The source offset used, or null when the picture is too small to find a source (nothing changed).
 */
export function spotHeal(data, w, h, cx, cy, r, options = {}) {
  r = Math.max(1, Math.min(MAX_RADIUS, Math.round(r)));
  const off = pickSource(data, w, h, cx, cy, r);
  if (!off) return null;
  const pad = 2, x0 = Math.max(0, Math.floor(cx - r - pad)), y0 = Math.max(0, Math.floor(cy - r - pad));
  const x1 = Math.min(w, Math.ceil(cx + r + pad + 1)), y1 = Math.min(h, Math.ceil(cy + r + pad + 1));
  const pw = x1 - x0, ph = y1 - y0;
  const dst = new Uint8ClampedArray(pw * ph * 4), src = new Uint8ClampedArray(pw * ph * 4);
  for (let y = 0; y < ph; y++) {
    dst.set(data.subarray(((y0 + y) * w + x0) * 4, ((y0 + y) * w + x1) * 4), y * pw * 4);
    const sy = Math.min(h - 1, Math.max(0, y0 + y + off.dy));
    for (let x = 0; x < pw; x++) {
      const sx = Math.min(w - 1, Math.max(0, x0 + x + off.dx));
      src.set(data.subarray((sy * w + sx) * 4, (sy * w + sx) * 4 + 4), (y * pw + x) * 4);
    }
  }
  healDisc(dst, src, pw, ph, cx - x0, cy - y0, r, options);
  for (let y = 0; y < ph; y++) data.set(dst.subarray(y * pw * 4, (y + 1) * pw * 4), ((y0 + y) * w + x0) * 4);
  return off;
}
