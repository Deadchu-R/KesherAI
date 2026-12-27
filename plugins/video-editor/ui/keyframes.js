// The video editor's keyframe curves, as pure functions (no page, no clock), so the same code runs in the player, in
// the saved project and in a test. packages/core/src/keyframes.ts holds the export's copy of clean / valueAt (a test
// keeps the two the same).
//
// A curve is a list of keys { t, v, ease? }: at `t` seconds into the clip (as played, after its speed) the value is `v`.
// `ease` shapes the way from this key to the next one: "linear" (default), "ease" (smooth start and end, as After
// Effects' Easy Ease), "hold" (stays at `v` until the next key, then jumps, as a stop-motion step), "bounce" (an
// ease-out bounce that lands on the next key) or "wave" (a damped overshoot that settles on the next key). Before the first
// key and after the last one the value stays as the first / last key says; no keys at all means "untouched".
(function () {
  "use strict";

  const EASES = ["linear", "ease", "hold", "bounce", "wave"];
  /** Two keys closer than this (seconds) are one key: a tap on a diamond must not make a twin beside it. */
  const SAME = 0.04;
  const MAX_KEYS = 64;
  const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const round = (x) => Math.round(x * 1000) / 1000;

  /**
   * A safe curve from anything that was saved or sent: finite numbers only, value kept between `min` and `max`,
   * unknown eases become "linear", sorted by time, keys that are the same moment merged (the later one wins).
   */
  function clean(given, min = 0, max = 1) {
    if (!Array.isArray(given)) return [];
    const out = [];
    for (const g of given.slice(0, MAX_KEYS * 4)) {
      const t = num(g?.t), v = num(g?.v);
      if (t === null || v === null || t < 0 || t > 86_400) continue;
      const key = { t: round(t), v: round(Math.min(max, Math.max(min, v))) };
      if (EASES.includes(g.ease) && g.ease !== "linear") key.ease = g.ease;
      out.push(key);
    }
    out.sort((a, b) => a.t - b.t);
    const merged = [];
    for (const k of out) {
      if (merged.length && k.t - merged[merged.length - 1].t < SAME) merged[merged.length - 1] = k;
      else merged.push(k);
    }
    return merged.slice(0, MAX_KEYS);
  }

  /** Ease-out bounce (the usual four arcs) of u in 0..1: 0 at 0, 1 at 1. */
  function bounce(u) {
    if (u < 1 / 2.75) return 7.5625 * u * u;
    if (u < 2 / 2.75) { u -= 1.5 / 2.75; return 7.5625 * u * u + 0.75; }
    if (u < 2.5 / 2.75) { u -= 2.25 / 2.75; return 7.5625 * u * u + 0.9375; }
    u -= 2.625 / 2.75;
    return 7.5625 * u * u + 0.984375;
  }

  /** How far along the way to the next key the curve is at fraction u (0..1); "wave" swings past 1 and settles on it. */
  function shape(ease, u) {
    if (ease === "ease") return u * u * (3 - 2 * u);
    if (ease === "bounce") return bounce(u);
    if (ease === "wave") return 1 - Math.cos(3 * Math.PI * u) * (1 - u) * (1 - u);
    return u;
  }

  /** The value at time t. `fallback` is returned for a curve with no keys. */
  function valueAt(keys, t, fallback = 1) {
    if (!keys?.length) return fallback;
    if (t <= keys[0].t) return keys[0].v;
    const last = keys[keys.length - 1];
    if (t >= last.t) return last.v;
    let i = 0;
    while (keys[i + 1].t <= t) i++;
    const a = keys[i], b = keys[i + 1];
    if (a.ease === "hold") return a.v;
    const u = (t - a.t) / (b.t - a.t);
    return a.v + (b.v - a.v) * shape(a.ease, u);
  }

  /**
   * What each animated property of a clip may be: opacity 0..1 (1 = as it is), scale 0.25..4 (1 = as it is), and the
   * picture's place x / y as a fraction of the frame from the middle (-1..1, 0 = centred). Keys are `clip[name]`.
   * `cb`, `cc` and `cs` are the colour's brightness, contrast and saturation over time (same ranges as color.js).
   */
  const PROPS = {
    opacity: { min: 0, max: 1, def: 1 },
    scale: { min: 0.25, max: 4, def: 1 },
    x: { min: -1, max: 1, def: 0 },
    y: { min: -1, max: 1, def: 0 },
    cb: { min: -0.5, max: 0.5, def: 0 },
    cc: { min: 0.5, max: 1.5, def: 1 },
    cs: { min: 0, max: 2, def: 1 },
    // Crop keys: a window inside the (cropped) picture over time. kz is its size (1 = all of it, 0.25 = 4x closer),
    // kx / ky its centre from the middle, as fractions of the picture.
    kz: { min: 0.25, max: 1, def: 1 },
    kx: { min: -0.375, max: 0.375, def: 0 },
    ky: { min: -0.375, max: 0.375, def: 0 },
  };

  /** The curve with a key at `t` (a key already there is replaced, but its ease is kept unless one is given). */
  function addKey(keys, t, v, ease, min = 0, max = 1) {
    const old = keys.find((k) => Math.abs(k.t - t) < SAME);
    const key = { t, v };
    const e = ease ?? old?.ease;
    if (EASES.includes(e) && e !== "linear") key.ease = e;
    return clean([...keys.filter((k) => k !== old), key], min, max);
  }

  /** Key number `i` moved to time `t` and value `v`. */
  function moveKey(keys, i, t, v, min = 0, max = 1) {
    if (!keys[i]) return keys;
    return clean([...keys.filter((_, j) => j !== i), { ...keys[i], t, v }], min, max);
  }

  /** The curve without key number `i`. */
  function removeKey(keys, i) {
    return keys.filter((_, j) => j !== i);
  }

  /** Key number `i` with another ease. */
  function setEase(keys, i, ease) {
    return keys.map((k, j) => (j === i ? (ease === "linear" || !EASES.includes(ease) ? { t: k.t, v: k.v } : { ...k, ease }) : k));
  }

  /**
   * The part of the curve from `from` to `to`, moved to start at 0: for a clip that was split or trimmed, so the
   * curve looks the same on what is left. The two edges get a key of their own, so nothing jumps.
   */
  function slice(keys, from, to, min = 0, max = 1) {
    if (!keys.length) return keys;
    const inner = keys.filter((k) => k.t > from + SAME && k.t < to - SAME).map((k) => ({ ...k, t: k.t - from }));
    // The first edge keeps its ease only when a key sits right there (mid-way it would ease a second time).
    const at = keys.find((k) => Math.abs(k.t - from) < SAME);
    const head = { t: 0, v: valueAt(keys, from), ...(at?.ease ? { ease: at.ease } : {}) };
    const tail = { t: to - from, v: valueAt(keys, to) };
    return clean([head, ...inner, tail], min, max);
  }

  globalThis.KKeyframes = { EASES, PROPS, clean, valueAt, shape, addKey, moveKey, removeKey, setEase, slice };
})();
