// Automation lanes for the sound editor's tracks (Audition's and Reaper's envelopes): a track's volume and balance drawn
// as a few breakpoints over time. This file is the editing and the picture of the curve as pure functions (no page, no
// audio device), tested in packages/core/src/sound-automation.test.ts; the maths that applies a curve while mixing is in
// mixer.js (`fillCurve`, `trackLane`), so playback (AudioWorklet), the meters and the export all agree.
//
// A point is { t, v, e? }: `t` samples from the start of the track, `v` the value, `e` "ease" (a smooth S up to the next
// point) or nothing (a straight line). A track keeps them as `track.auto = { vol?, pan? }`:
//   vol: a factor 0 … 2 (1 = the track's own level; it multiplies the track's volume slider),
//   pan: -1 (left) … 1 (right); while it has points it replaces the track's balance slider.
// Like every plugin script it is a classic script that sets one global (`KAuto`), so the page, a worker and a test load it alike.
(function () {
  "use strict";

  /** The kinds of curve and the range of each; a track may have at most `max` points per curve so a bad file cannot hang the page. */
  const KINDS = {
    vol: { min: 0, max: 2, flat: 1 },
    pan: { min: -1, max: 1, flat: 0 },
    // The master bus's lanes (mixer.js makeBus); their `t` counts from the start of the MIX, not of a track.
    master: { min: 0, max: 2, flat: 1 }, // a factor on the master volume
    ceiling: { min: -24, max: 0, flat: -1 }, // the limiter's ceiling, dB
    width: { min: 0, max: 2, flat: 1 }, // stereo width (the side's gain)
    chorus: { min: 0, max: 1, flat: 0 }, // the chorus' mix
  };
  /** The master bus's lanes, in the order the panel lists them. */
  const BUS_KINDS = ["master", "ceiling", "width", "chorus"];
  const MAX_POINTS = 200;
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

  /**
   * Cleans a list of points from anywhere (a saved project, a chat tool): keeps well-formed ones, clamps them into
   * the track (0 … len samples) and the curve's range, sorts by time, lets a later point replace an earlier one at the
   * same time, and stops at the point limit.
   *
   * @param {unknown} list  Anything.
   * @param {number} len  The track's length in samples.
   * @param {"vol" | "pan"} kind  Which curve.
   * @returns {{t: number, v: number, e?: "ease"}[]} A new array.
   */
  function clean(list, len, kind) {
    const K = KINDS[kind];
    if (!K || !Array.isArray(list)) return [];
    const end = Math.max(0, Math.floor(len) || 0), byT = new Map();
    for (const p of list) {
      if (!p || !Number.isFinite(p.t) || !Number.isFinite(p.v)) continue;
      const t = Math.round(clamp(p.t, 0, end));
      byT.set(t, p.e === "ease" ? { t, v: clamp(p.v, K.min, K.max), e: "ease" } : { t, v: clamp(p.v, K.min, K.max) });
    }
    return [...byT.values()].sort((a, b) => a.t - b.t).slice(0, MAX_POINTS);
  }

  /** The `auto` of a track, cleaned (a curve with no points is left out); `undefined` when nothing is automated. */
  function cleanAuto(auto, len) {
    const vol = clean(auto && auto.vol, len, "vol"), pan = clean(auto && auto.pan, len, "pan");
    if (!vol.length && !pan.length) return undefined;
    return { ...(vol.length ? { vol } : {}), ...(pan.length ? { pan } : {}) };
  }

  /**
   * The master bus's `auto` (`{ master?, ceiling?, width?, chorus? }`), cleaned like a track's: bad points dropped, values
   * clamped, `len` = the mix's length in samples; a lane with no points is left out; `undefined` when nothing is automated.
   * Used on whatever comes from a saved file or a chat tool, and after every edit.
   */
  function cleanBus(auto, len) {
    const out = {};
    for (const k of BUS_KINDS) { const list = clean(auto && auto[k], len, k); if (list.length) out[k] = list; }
    return Object.keys(out).length ? out : undefined;
  }

  /** A new list with a point put at (t, v); a point already at that time is replaced. */
  function addPoint(points, t, v, len, kind, e) {
    return clean([...(points || []), { t, v, ...(e === "ease" ? { e } : {}) }], len, kind);
  }

  /** A new list without point `i`. */
  function removePoint(points, i) { return (points || []).filter((_, k) => k !== i); }

  /**
   * Moves point `i` to (t, v). A point cannot pass its neighbours (it stops one sample short of them), so the order,
   * and which point the finger holds, never changes.
   *
   * @returns {{points: object[], index: number}} the new list and the same point's index in it
   */
  function movePoint(points, i, t, v, len, kind) {
    const list = (points || []).map((p) => ({ ...p })), K = KINDS[kind];
    if (!list[i] || !K) return { points: list, index: i };
    const lo = i > 0 ? list[i - 1].t + 1 : 0, hi = i < list.length - 1 ? list[i + 1].t - 1 : Math.max(0, Math.floor(len));
    list[i].t = Math.round(clamp(t, lo, Math.max(lo, hi)));
    list[i].v = clamp(v, K.min, K.max);
    return { points: list, index: i };
  }

  /** A new list where the stretch after point `i` goes from straight to smooth, or back. */
  function toggleEase(points, i) {
    return (points || []).map((p, k) => {
      if (k !== i) return p;
      const { e, ...rest } = p;
      return e === "ease" ? rest : { ...rest, e: "ease" };
    });
  }

  /** The curve's value at sample `t`, through the mixer's own curve code (held at both ends, `flat` when empty), so the picture shows what is heard. */
  function valueAt(points, t, kind) {
    return globalThis.KMixer.fillCurve(points, t, 1, new Float32Array(1), KINDS[kind] ? KINDS[kind].flat : 0)[0];
  }

  /**
   * Where a point is drawn: x across the box (the track's `len` samples over `w` pixels) and y down it (the top is the
   * curve's highest value). The box is `{ w, h }` in CSS pixels; a little margin keeps a point at the top or bottom visible.
   */
  function toXY(p, kind, len, box) {
    const K = KINDS[kind], m = 6;
    return { x: len > 0 ? (p.t / len) * box.w : 0, y: m + (1 - (p.v - K.min) / (K.max - K.min)) * (box.h - 2 * m) };
  }

  /** The point (time in samples, value) under pixel (x, y) in the box: the opposite of toXY, clamped into the track and the range. */
  function fromXY(x, y, kind, len, box) {
    const K = KINDS[kind], m = 6;
    return {
      t: Math.round(clamp(box.w > 0 ? (x / box.w) * len : 0, 0, len)),
      v: clamp(K.min + (1 - (y - m) / (box.h - 2 * m)) * (K.max - K.min), K.min, K.max),
    };
  }

  /** The index of the nearest point within `radius` pixels of (x, y), or -1 (a finger-sized radius makes a point easy to grab). */
  function hitPoint(points, x, y, kind, len, box, radius = 14) {
    let best = -1, bd = radius * radius;
    (points || []).forEach((p, i) => {
      const q = toXY(p, kind, len, box), d = (q.x - x) * (q.x - x) + (q.y - y) * (q.y - y);
      if (d <= bd) { bd = d; best = i; }
    });
    return best;
  }

  /**
   * The curve as a polyline for drawing, as [x0, y0, x1, y1, …] in box pixels: one point every `step` pixels from x = `from`
   * to x = `to` (default the whole box; pass the visible part of a long track), so the S of an "ease" segment looks right.
   */
  function polyline(points, kind, len, box, from = 0, to = box.w, step = 3) {
    const a = Math.max(0, from), b = Math.min(box.w, to), out = [];
    if (!(b > a) || !(box.w > 0)) return out;
    const n = Math.max(1, Math.ceil((b - a) / step));
    for (let i = 0; i <= n; i++) {
      const x = Math.min(b, a + i * step);
      out.push(x, toXY({ t: 0, v: valueAt(points, (x / box.w) * len, kind) }, kind, len, box).y);
    }
    return out;
  }

  /** A short readable value: volume, width, chorus as a percent ("80%"), the ceiling in dB, balance as "L40" / "R40" / "C". `he` only changes the letters L, R, C. */
  function describe(kind, v, he) {
    if (kind === "vol" || kind === "master" || kind === "width" || kind === "chorus") return `${Math.round(v * 100)}%`;
    if (kind === "ceiling") return `${(Math.round(v * 10) / 10).toFixed(1)} dB`;
    const n = Math.round(Math.abs(v) * 100);
    if (!n) return he ? "מרכז" : "C";
    return (v < 0 ? (he ? "ש" : "L") : (he ? "י" : "R")) + n;
  }

  /**
   * Reads a chat tool's points: times in SECONDS and a level as a PERCENT (volume 0-200) or -100 … 100 (balance), into
   * track points at `rate` (a `ceiling` level is in dB, as it is, not divided by 100). Bad entries are dropped. `ease` may be true or "ease".
   */
  function fromUser(list, kind, rate, len) {
    if (!Array.isArray(list)) return [];
    return clean(list.map((p) => (p && typeof p === "object" ? { t: Number(p.t ?? p.at ?? p.time) * rate, v: Number(p.v ?? p.value ?? p.level) / (kind === "ceiling" ? 1 : 100), e: p.ease === true || p.ease === "ease" || p.e === "ease" ? "ease" : undefined } : null)), len, kind);
  }

  globalThis.KAuto = { KINDS, BUS_KINDS, MAX_POINTS, clean, cleanAuto, cleanBus, addPoint, removePoint, movePoint, toggleEase, valueAt, toXY, fromXY, hitPoint, polyline, describe, fromUser };
})();
