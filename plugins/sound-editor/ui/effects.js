// Track effects for the sound editor, as pure functions on sample arrays (no audio device, no clock): an equaliser
// (RBJ "Audio EQ Cookbook" biquads: cuts, shelves and a presence bell), a compressor (a feed-forward peak compressor
// with attack and release, one level for all channels so stereo keeps its place) and a reverb (Schroeder: four
// parallel combs into two all-passes), a noise gate, a de-esser, a look-ahead limiter, a chorus and a stereo widener. They are the DAW basics of Audition, Audacity and GarageBand, with no library.
// Every function changes only samples [a, b) of the channels it is given and keeps them inside -1 … 1.

/** The effects the editor offers, by name. */
export const EFFECTS = ["lowCut", "highCut", "bass", "treble", "voice", "compress", "reverb", "gate", "deess", "limiter", "chorus", "widen"];

const clip = (v) => (v > 1 ? 1 : v < -1 ? -1 : v);

/**
 * The coefficients of one biquad filter (normalised so a0 = 1).
 *
 * @param type - "highpass", "lowpass", "lowshelf", "highshelf" or "peak".
 * @param f0 - The corner or centre frequency in Hz (kept below Nyquist).
 * @param q - The quality (0.707 is the flat, Butterworth-like cut).
 * @param gainDb - The boost (+) or cut (-) in dB, for shelves and the bell only.
 * @param rate - Samples per second.
 * @returns `{ b0, b1, b2, a1, a2 }`.
 */
export function biquad(type, f0, q, gainDb, rate) {
  const f = Math.max(10, Math.min(f0, rate * 0.45));
  const w = (2 * Math.PI * f) / rate, cos = Math.cos(w), sin = Math.sin(w);
  const alpha = sin / (2 * Math.max(0.05, q));
  const A = Math.pow(10, (gainDb || 0) / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === "highpass") {
    b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else if (type === "lowpass") {
    b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else if (type === "peak") {
    b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A;
  } else {
    // Shelves (slope S = 1): 2*sqrt(A)*alpha is the cookbook's shelf term.
    const s = 2 * Math.sqrt(A) * (sin / 2) * Math.SQRT2;
    if (type === "lowshelf") {
      b0 = A * ((A + 1) - (A - 1) * cos + s); b1 = 2 * A * ((A - 1) - (A + 1) * cos); b2 = A * ((A + 1) - (A - 1) * cos - s);
      a0 = (A + 1) + (A - 1) * cos + s; a1 = -2 * ((A - 1) + (A + 1) * cos); a2 = (A + 1) + (A - 1) * cos - s;
    } else {
      b0 = A * ((A + 1) + (A - 1) * cos + s); b1 = -2 * A * ((A - 1) + (A + 1) * cos); b2 = A * ((A + 1) + (A - 1) * cos - s);
      a0 = (A + 1) - (A - 1) * cos + s; a1 = 2 * ((A - 1) - (A + 1) * cos); a2 = (A + 1) - (A - 1) * cos - s;
    }
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** Runs one biquad over samples [a, b) of `x` in place (direct form I, state starts silent at `a`). */
export function runBiquad(x, a, b, k) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = a; i < b; i++) {
    const v = x[i], y = k.b0 * v + k.b1 * x1 + k.b2 * x2 - k.a1 * y1 - k.a2 * y2;
    x2 = x1; x1 = v; y2 = y1; y1 = y;
    x[i] = clip(y);
  }
}

/** The filter chains behind the equaliser names: [type, Hz, q, dB] steps run one after the other. */
const EQ = {
  lowCut: [["highpass", 80, 0.707, 0]],
  highCut: [["lowpass", 8000, 0.707, 0]],
  bass: [["lowshelf", 120, 0.707, 6]],
  treble: [["highshelf", 6000, 0.707, 6]],
  voice: [["highpass", 90, 0.707, 0], ["peak", 3000, 1, 3]],
};

/**
 * A feed-forward compressor: above `threshold` (dB) the level rises 1 dB for every `ratio` dB of the input. The level
 * is the loudest channel (stereo stays together), smoothed with an attack and a release, and the loss is made up so
 * the loudest peak of the stretch stays where it was.
 *
 * @param chans - Float32Array per channel.
 * @param a - First sample.
 * @param b - End sample (not included).
 * @param rate - Samples per second.
 * @param o - Optional `{ threshold: -18, ratio: 3, attack: 0.01, release: 0.12 }` (dB, ratio, seconds).
 */
export function compress(chans, a, b, rate, o = {}) {
  const th = o.threshold ?? -18, ratio = Math.max(1, o.ratio ?? 3);
  const atk = Math.exp(-1 / (Math.max(0.0005, o.attack ?? 0.01) * rate));
  const rel = Math.exp(-1 / (Math.max(0.005, o.release ?? 0.12) * rate));
  let env = 0, peakBefore = 0, peakAfter = 0;
  const gains = new Float32Array(Math.max(0, b - a));
  for (let i = a; i < b; i++) {
    let lvl = 0;
    for (const c of chans) lvl = Math.max(lvl, Math.abs(c[i]));
    peakBefore = Math.max(peakBefore, lvl);
    env = lvl > env ? atk * env + (1 - atk) * lvl : rel * env + (1 - rel) * lvl;
    const db = 20 * Math.log10(Math.max(env, 1e-9));
    const over = db - th;
    gains[i - a] = over > 0 ? Math.pow(10, (over / ratio - over) / 20) : 1;
  }
  for (let i = a; i < b; i++) for (const c of chans) { c[i] *= gains[i - a]; peakAfter = Math.max(peakAfter, Math.abs(c[i])); }
  const make = peakAfter > 1e-6 ? peakBefore / peakAfter : 1;
  for (let i = a; i < b; i++) for (const c of chans) c[i] = clip(c[i] * make);
}

/**
 * Schroeder's reverb: four comb filters side by side and two all-passes after them, mixed in at `wet`. The room's
 * tail is cut at the end of the stretch (like the editor's echo), so the sound keeps its length.
 *
 * @param chans - Float32Array per channel.
 * @param a - First sample.
 * @param b - End sample (not included).
 * @param rate - Samples per second.
 * @param wet - How much room is mixed in (0 to 1, default 0.25).
 */
export function reverb(chans, a, b, rate, wet = 0.25) {
  const w = Math.max(0, Math.min(1, wet));
  const combs = [0.0297, 0.0371, 0.0411, 0.0437].map((s) => Math.max(1, Math.round(s * rate)));
  const passes = [0.005, 0.0017].map((s) => Math.max(1, Math.round(s * rate)));
  chans.forEach((c, ch) => {
    const off = ch * 23; // a slightly different room per channel widens the stereo
    const n = b - a;
    const dry = c.slice(a, b), out = new Float32Array(n);
    for (const d0 of combs) {
      const d = d0 + off, buf = new Float32Array(d);
      let p = 0, low = 0;
      for (let i = 0; i < n; i++) {
        const y = buf[p];
        low = y * 0.7 + low * 0.3; // the tail darkens as it fades
        buf[p] = dry[i] + low * 0.78;
        p = (p + 1) % d;
        out[i] += y * 0.25;
      }
    }
    for (const d of passes) {
      const buf = new Float32Array(d);
      let p = 0;
      for (let i = 0; i < n; i++) {
        const z = buf[p], v = out[i] + z * 0.5;
        buf[p] = v;
        out[i] = z - v * 0.5;
        p = (p + 1) % d;
      }
    }
    for (let i = 0; i < n; i++) c[a + i] = clip(dry[i] * (1 - w * 0.5) + out[i] * w * 2);
  });
}

/**
 * A look-ahead brick-wall limiter (Audition's Hard Limiter, Ableton's Limiter): no sample of the stretch goes above
 * `ceiling` dBFS. Every sample asks for the gain that would bring it down to the ceiling; the smallest ask in the next
 * `lookahead` seconds is taken, then smoothed with a moving average of that length, so the level comes down before a
 * peak (no clicks) and the average can never be above any of the asks it covers. The loudest channel drives all
 * channels, so stereo keeps its place.
 *
 * @param chans - Float32Array per channel.
 * @param a - First sample.
 * @param b - End sample (not included).
 * @param rate - Samples per second.
 * @param o - Optional `{ ceiling: -1, lookahead: 0.005, release: 0 }` (dBFS, seconds, seconds; the ceiling is kept between
 *   -12 and 0). `release` slows the way back up after a peak (0 to 0.5 s; 0 = as fast as the look-ahead allows); the gain
 *   only ever comes back more slowly, so the ceiling still holds.
 */
export function limiter(chans, a, b, rate, o = {}) {
  const n = b - a;
  if (n < 1) return;
  const ceil = Math.pow(10, Math.min(0, Math.max(-12, o.ceiling ?? -1)) / 20);
  const L = Math.max(1, Math.round(Math.min(0.05, Math.max(0.001, o.lookahead ?? 0.005)) * rate));
  // r[i]: the gain sample i alone needs.
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let lvl = 0;
    for (const c of chans) lvl = Math.max(lvl, Math.abs(c[a + i]));
    r[i] = lvl > ceil ? ceil / lvl : 1;
  }
  // m[k] (k = j + L - 1, j from 1 - L to n - 1): the smallest r over the window [max(j, 0), min(j + L - 1, n - 1)], by a monotonic queue.
  const total = n + L - 1, m = new Float32Array(total), q = new Int32Array(n);
  let head = 0, tail = 0, nextIn = 0;
  for (let k = 0; k < total; k++) {
    const j = k - (L - 1), hi = Math.min(j + L - 1, n - 1);
    for (; nextIn <= hi; nextIn++) { while (tail > head && r[q[tail - 1]] >= r[nextIn]) tail--; q[tail++] = nextIn; }
    while (q[head] < Math.max(j, 0)) head++;
    m[k] = r[q[head]];
  }
  // Gain at i: the mean of the L windows that all contain i (j from i - L + 1 to i), a running sum; with a release, the
  // gain goes down at once but comes back up along a curve of that time (never above the gain the ceiling needs).
  const relS = Math.min(0.5, Math.max(0, o.release ?? 0)), up = relS > 0 ? 1 - Math.exp(-1 / (relS * rate)) : 1;
  let sum = 0, cur = 1;
  for (let k = 0; k < L - 1; k++) sum += m[k];
  for (let i = 0; i < n; i++) {
    sum += m[i + L - 1];
    const want = Math.min(r[i], sum / L);
    cur = want < cur ? want : cur + (want - cur) * up;
    const g = cur;
    for (const c of chans) c[a + i] *= g;
    sum -= m[i];
  }
}

/**
 * A chorus: each channel is mixed with a copy of itself that is delayed by about 20 ms, the delay swaying slowly
 * (a sine LFO) so the copy drifts in pitch and the sound thickens. The second channel sways a quarter turn later, so
 * a stereo sound also widens. The sound keeps its length.
 *
 * @param chans - Float32Array per channel.
 * @param a - First sample.
 * @param b - End sample (not included).
 * @param rate - Samples per second.
 * @param o - Optional `{ rate: 0.8, depth: 0.004, delay: 0.02, mix: 0.5 }` (Hz, seconds, seconds, 0 to 1).
 */
export function chorus(chans, a, b, rate, o = {}) {
  const hz = Math.min(5, Math.max(0.1, o.rate ?? 0.8)), depth = Math.min(0.01, Math.max(0, o.depth ?? 0.004));
  const base = Math.min(0.04, Math.max(depth + 0.001, o.delay ?? 0.02)), mix = Math.min(1, Math.max(0, o.mix ?? 0.5));
  const n = b - a;
  chans.forEach((c, ch) => {
    const dry = c.slice(a, b), phase = (ch % 4) * (Math.PI / 2);
    for (let i = 0; i < n; i++) {
      const d = (base + depth * Math.sin((2 * Math.PI * hz * i) / rate + phase)) * rate;
      const p = i - d, k = Math.floor(p), f = p - k;
      const x0 = k >= 0 && k < n ? dry[k] : 0, x1 = k + 1 >= 0 && k + 1 < n ? dry[k + 1] : 0;
      c[a + i] = clip(dry[i] * (1 - mix * 0.5) + (x0 + (x1 - x0) * f) * mix * 0.7);
    }
  });
}

/**
 * Stereo width by mid and side: the side (left minus right) is multiplied by `amount`, the middle is left alone, so
 * a centred voice stays put while the room gets wider (more than 1) or narrower (under 1; 0 is mono). Only a two
 * channel sound changes; any other is left as it is.
 *
 * @param chans - Float32Array per channel.
 * @param a - First sample.
 * @param b - End sample (not included).
 * @param amount - The side's gain, 0 to 3 (default 1.6).
 */
export function widen(chans, a, b, amount = 1.6) {
  if (chans.length !== 2) return;
  const k = Math.min(3, Math.max(0, Number.isFinite(amount) ? amount : 1.6)), [l, r] = chans;
  for (let i = a; i < b; i++) {
    const mid = (l[i] + r[i]) / 2, side = ((l[i] - r[i]) / 2) * k;
    l[i] = clip(mid + side); r[i] = clip(mid - side);
  }
}

/**
 * The effect sliders: for each effect that has one, `key` (the setting it sets), `min`, `max`, `def` and `unit` ("dB" or "%").
 * Gate and de-esser set a threshold, the limiter its ceiling, the chorus its mix and the wider-stereo effect the side's
 * gain (both in percent, 100 = as is for width). A whole number each; effects.js clamps whatever arrives.
 */
export const FX_RANGE = {
  gate: { key: "threshold", min: -70, max: -20, def: -45, unit: "dB" },
  deess: { key: "threshold", min: -50, max: -10, def: -30, unit: "dB" },
  limiter: { key: "ceiling", min: -12, max: 0, def: -1, unit: "dB" },
  chorus: { key: "mix", min: 0, max: 100, def: 50, unit: "%" },
  widen: { key: "amount", min: 0, max: 300, def: 160, unit: "%" },
};

/**
 * Second sliders, for effects that have two: the limiter's look-ahead in milliseconds (how early it starts to come down
 * before a peak: short keeps punch, long is smoother). Same shape as {@link FX_RANGE}.
 */
export const FX_RANGE2 = {
  limiter: { key: "lookahead", min: 1, max: 50, def: 5, unit: "ms" },
};

/**
 * Third sliders: the limiter's release in milliseconds (how slowly it comes back up after a peak; 0 = at once, longer
 * pumps less on dense sound). Same shape as {@link FX_RANGE}.
 */
export const FX_RANGE3 = {
  limiter: { key: "release", min: 0, max: 500, def: 0, unit: "ms" },
};

/**
 * The effect settings from the sliders (or saved data), safe to hand to the effects: each value is a finite number
 * inside its slider range (rounded to a whole unit), anything else is the default. Never throws.
 *
 * @param o - `{ gate?: { threshold? }, deess?: { threshold? }, limiter?: { ceiling?, lookahead?, release? }, chorus?: { mix? }, widen?: { amount? } }` or anything.
 * @returns The same shape with every value filled in.
 */
export function cleanFxOpts(o) {
  const out = {};
  const clean = (k, r) => {
    const v = o?.[k]?.[r.key];
    return typeof v === "number" && Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, Math.round(v))) : r.def;
  };
  for (const [k, r] of Object.entries(FX_RANGE)) out[k] = { [r.key]: clean(k, r) };
  for (const [k, r] of Object.entries(FX_RANGE2)) out[k][r.key] = clean(k, r);
  for (const [k, r] of Object.entries(FX_RANGE3)) out[k][r.key] = clean(k, r);
  return out;
}

/**
 * A noise gate: while the level (the loudest channel, smoothed) is under `threshold` dB the sound is pulled down by
 * `floor` dB, so hiss and room noise between words go quiet; above it the sound passes. A short `hold` keeps the gate
 * open through the tail of a word, and the attack and release ramps keep it from clicking. Stereo stays together.
 *
 * @param chans - Float32Array per channel.
 * @param a - First sample.
 * @param b - End sample (not included).
 * @param rate - Samples per second.
 * @param o - Optional `{ threshold: -45, floor: -30, attack: 0.005, hold: 0.06, release: 0.05 }` (dB, dB, seconds).
 */
export function gate(chans, a, b, rate, o = {}) {
  const th = Math.pow(10, (o.threshold ?? -45) / 20), low = Math.pow(10, -Math.abs(o.floor ?? 30) / 20);
  const atk = 1 - Math.exp(-1 / (Math.max(0.0005, o.attack ?? 0.005) * rate));
  const rel = 1 - Math.exp(-1 / (Math.max(0.005, o.release ?? 0.05) * rate));
  const hold = Math.round(Math.max(0, o.hold ?? 0.06) * rate);
  // A peak follower that falls over ~20 ms, so one zero crossing does not close the gate.
  const fall = Math.exp(-1 / (0.02 * rate));
  let env = 0, left = 0, g = low;
  for (let i = a; i < b; i++) {
    let lvl = 0;
    for (const c of chans) lvl = Math.max(lvl, Math.abs(c[i]));
    env = lvl > env ? lvl : env * fall;
    if (env >= th) left = hold;
    const open = env >= th || left-- > 0;
    g += ((open ? 1 : low) - g) * (open ? atk : rel);
    for (const c of chans) c[i] = clip(c[i] * g);
  }
}

/**
 * A de-esser: the highs (above `freq`) are watched, and when they rise over `threshold` dB only that band is pulled
 * down, by up to `max` dB, so sharp "s" and "sh" sounds soften while the rest of the voice is left alone.
 *
 * @param chans - Float32Array per channel.
 * @param a - First sample.
 * @param b - End sample (not included).
 * @param rate - Samples per second.
 * @param o - Optional `{ freq: 5500, threshold: -30, max: 9, attack: 0.002, release: 0.04 }` (Hz, dB, dB, seconds).
 */
export function deess(chans, a, b, rate, o = {}) {
  const th = Math.pow(10, (o.threshold ?? -30) / 20), maxCut = Math.pow(10, -Math.abs(o.max ?? 9) / 20);
  // The band is what a low-pass leaves out (x - lowpass(x)), so band + the rest always add back to the original sound.
  const k = biquad("lowpass", o.freq ?? 5500, 0.707, 0, rate);
  const atk = Math.exp(-1 / (Math.max(0.0005, o.attack ?? 0.002) * rate)), rel = Math.exp(-1 / (Math.max(0.005, o.release ?? 0.04) * rate));
  const bands = chans.map((c) => { const lp = Float32Array.from(c.subarray(a, b)); runBiquad(lp, 0, lp.length, k); return lp.map((v, i) => c[a + i] - v); });
  let env = 0;
  for (let i = 0; i < b - a; i++) {
    let lvl = 0;
    for (const h of bands) lvl = Math.max(lvl, Math.abs(h[i]));
    env = lvl > env ? atk * env + (1 - atk) * lvl : rel * env + (1 - rel) * lvl;
    // Over the threshold the band is lowered towards the threshold, but never by more than `max`.
    const g = env > th ? Math.max(maxCut, th / env) : 1;
    chans.forEach((c, n) => { c[a + i] = clip(c[a + i] - bands[n][i] * (1 - g)); });
  }
}

/**
 * Applies a named effect to samples [a, b) of every channel, in place.
 *
 * @param name - One of {@link EFFECTS}.
 * @param chans - Float32Array per channel.
 * @param a - First sample.
 * @param b - End sample (not included).
 * @param rate - Samples per second.
 * @param opts - Optional slider values (see {@link cleanFxOpts}): gate and de-esser thresholds, limiter ceiling, chorus mix, stereo width.
 * @returns false when the name is unknown or the stretch is empty (nothing changed).
 */
export function applyEffect(name, chans, a, b, rate, opts) {
  a = Math.max(0, Math.floor(a)); b = Math.min(chans[0]?.length ?? 0, Math.floor(b));
  if (!(b > a) || !EFFECTS.includes(name)) return false;
  if (name === "compress") compress(chans, a, b, rate);
  else if (name === "reverb") reverb(chans, a, b, rate);
  else if (name === "gate") gate(chans, a, b, rate, cleanFxOpts(opts).gate);
  else if (name === "deess") deess(chans, a, b, rate, cleanFxOpts(opts).deess);
  else if (name === "limiter") {
    const l = cleanFxOpts(opts).limiter;
    limiter(chans, a, b, rate, { ceiling: l.ceiling, lookahead: l.lookahead / 1000, release: l.release / 1000 });
  }
  else if (name === "chorus") chorus(chans, a, b, rate, { mix: cleanFxOpts(opts).chorus.mix / 100 });
  else if (name === "widen") widen(chans, a, b, cleanFxOpts(opts).widen.amount / 100);
  else for (const [t, f, q, g] of EQ[name]) { const k = biquad(t, f, q, g, rate); for (const c of chans) runBiquad(c, a, b, k); }
  return true;
}

/**
 * A track's effect chain, for the mixer: the same effects one after another on a COPY of the track's samples, so the
 * original stays untouched and the chain can be changed or emptied again. Unknown names are skipped; each name is used
 * once (a repeated one would only stack the same boost).
 *
 * @param src - Float32Array per channel (not changed).
 * @param chain - Effect names from {@link EFFECTS}, applied in order.
 * @param rate - Samples per second.
 * @param opts - The sliders' values, as for {@link applyEffect}.
 * @returns New channels with the chain applied (the very `src` array when the chain is empty).
 */
export function renderChain(src, chain, rate, opts) {
  const names = [...new Set(Array.isArray(chain) ? chain : [])].filter((n) => EFFECTS.includes(n));
  if (!names.length) return src;
  const out = src.map((c) => Float32Array.from(c));
  for (const n of names) applyEffect(n, out, 0, out[0]?.length ?? 0, rate, opts);
  return out;
}
