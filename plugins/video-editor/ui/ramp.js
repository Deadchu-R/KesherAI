// The video editor's speed ramps, as pure functions (no page, no clock): a curve of the speed over a stretch of the
// source, cut into a few pieces that each play at one speed. packages/core/src/video-ramp.ts holds the export side's
// copy (a test keeps the two the same). Applying a ramp replaces the clip by its pieces (the timeline, the player and
// the export already know "a clip with a speed"), so one undo step takes it back.
//
// A ramp's keys are on the stretch as a share of the source (t 0 to 1), the speed v is 0.25 to 4; `ease` as keyframes.js.
(function () {
  "use strict";

  const SPEED = { min: 0.25, max: 4 };
  const MAX_PIECES = 24;
  const MIN_PIECE = 0.1;
  const round3 = (x) => Math.round(x * 1000) / 1000;
  const round2 = (x) => Math.round(x * 100) / 100;
  const clampSpeed = (v) => Math.min(SPEED.max, Math.max(SPEED.min, v));

  /** The ready-made ramps: id, Hebrew and English name, keys. */
  const PRESETS = [
    { id: "slowdown", he: "האטה", en: "Slow down", keys: [{ t: 0, v: 1, ease: "ease" }, { t: 1, v: 0.25 }] },
    { id: "speedup", he: "האצה", en: "Speed up", keys: [{ t: 0, v: 0.5, ease: "ease" }, { t: 1, v: 3 }] },
    { id: "hero", he: "רגע גיבור", en: "Hero moment", keys: [{ t: 0, v: 1, ease: "ease" }, { t: 0.35, v: 1, ease: "ease" }, { t: 0.5, v: 0.3, ease: "ease" }, { t: 0.65, v: 1, ease: "ease" }, { t: 1, v: 1 }] },
    { id: "bullet", he: "זמן קליעה", en: "Bullet time", keys: [{ t: 0, v: 1.5, ease: "ease" }, { t: 0.3, v: 1.5, ease: "ease" }, { t: 0.45, v: 0.25 }, { t: 0.55, v: 0.25, ease: "ease" }, { t: 0.7, v: 1.5, ease: "ease" }, { t: 1, v: 1.5 }] },
  ];

  /** A safe curve from anything saved or sent; fewer than two keys or one single speed is not a ramp (empty). */
  function clean(given) {
    if (!Array.isArray(given)) return [];
    const keys = [];
    for (const g of given.slice(0, 64)) {
      const t = g?.t, v = g?.v;
      if (typeof t !== "number" || typeof v !== "number" || !Number.isFinite(t) || !Number.isFinite(v) || t < 0 || t > 1) continue;
      const k = { t: round3(t), v: round2(clampSpeed(v)) };
      if (g.ease === "ease" || g.ease === "hold") k.ease = g.ease;
      keys.push(k);
    }
    keys.sort((a, b) => a.t - b.t);
    const out = keys.filter((k, i) => i === 0 || k.t - keys[i - 1].t >= 0.01).slice(0, 16);
    return out.length >= 2 && out.some((k) => k.v !== out[0].v) ? out : [];
  }

  /** The speed at `u` (0 to 1 of the stretch). */
  function speedAt(keys, u) {
    return clampSpeed(globalThis.KKeyframes.valueAt(keys, Math.min(1, Math.max(0, u)), 1));
  }

  /**
   * The stretch from to (source seconds) as pieces { from, to, speed } of about equal played length that join exactly,
   * none shorter than 0.1 s, at most 24; junk gives one normal piece.
   */
  function pieces(from, to, ramp) {
    const keys = clean(ramp), span = to - from;
    if (!(span > 0)) return [];
    if (!keys.length) return [{ from: round3(from), to: round3(to), speed: 1 }];
    const N = 240, played = [0];
    for (let i = 0; i < N; i++) played.push(played[i] + span / N / speedAt(keys, (i + 0.5) / N));
    const total = played[N];
    const at = (target) => {
      let lo = 0, hi = N;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (played[m] <= target) lo = m; else hi = m; }
      const seg = played[hi] - played[lo];
      return (lo + (seg > 0 ? (target - played[lo]) / seg : 0)) / N;
    };
    for (let n = Math.min(MAX_PIECES, Math.floor(span / MIN_PIECE)); n >= 1; n--) {
      const cuts = [0, ...Array.from({ length: n - 1 }, (_, i) => at((total * (i + 1)) / n)), 1].map((u, i, a) => (i === 0 ? from : i === a.length - 1 ? to : round3(from + span * u)));
      if (cuts.some((c, i) => i > 0 && c - cuts[i - 1] < MIN_PIECE - 1e-9)) continue;
      return cuts.slice(1).map((end, i) => {
        const a = cuts[i], mid = (a + end) / 2;
        return { from: round3(a), to: round3(end), speed: round2(clampSpeed(n === 1 ? span / total : speedAt(keys, (mid - from) / span))) };
      });
    }
    return [{ from: round3(from), to: round3(to), speed: round2(clampSpeed(span / total)) }];
  }

  /** A keyframe curve (seconds as played) from `a` to `b`, moved to 0 and stretched by `scale` (keyframes.js `slice`, then scaled). */
  function slice(keys, a, b, scale = 1) {
    if (!keys?.length) return [];
    return globalThis.KKeyframes.slice(keys, a, b, -1e9, 1e9).map((k) => ({ ...k, t: round3(k.t * scale) }));
  }

  // Drawing the curve by hand: the graph is left to right over the stretch, and up is faster on a doubling scale, so
  // 1x is in the middle, 4x at the top and 0.25x at the bottom. Keys are eased, the first and last stay at the ends.
  const FLAT = () => [{ t: 0, v: 1, ease: "ease" }, { t: 1, v: 1, ease: "ease" }];
  const graphY = (v) => (2 - Math.log2(clampSpeed(v))) / 4;
  const speedOfY = (y) => {
    const v = round2(2 ** (2 - 4 * Math.min(1, Math.max(0, y))));
    return Math.abs(v - 1) <= 0.07 ? 1 : clampSpeed(v); // near the middle snaps to normal speed
  };
  /** The key under a finger at (x, y), both 0 to 1 of the graph, or -1; `rx` and `ry` are the reach in the same units. */
  function hit(keys, x, y, rx, ry) {
    let best = -1, near = 1;
    keys.forEach((k, i) => {
      const d = Math.hypot((k.t - x) / rx, (graphY(k.v) - y) / ry);
      if (d <= near) { near = d; best = i; }
    });
    return best;
  }
  /** A new point at (x, y): the new keys and its index; -1 when there is no room (16 keys, or one right there). */
  function addKey(keys, x, y) {
    const t = round3(x);
    if (keys.length >= 16 || !(t > 0 && t < 1) || keys.some((k) => Math.abs(k.t - t) < 0.02)) return { keys, i: -1 };
    const i = keys.findIndex((k) => k.t > t);
    return { keys: [...keys.slice(0, i), { t, v: speedOfY(y), ease: "ease" }, ...keys.slice(i)], i };
  }
  /** Point `i` dragged to (x, y): it never passes its neighbours, and the two ends only go up and down. */
  function moveKey(keys, i, x, y) {
    const end = i === 0 || i === keys.length - 1;
    const t = end ? keys[i].t : round3(Math.min(keys[i + 1].t - 0.02, Math.max(keys[i - 1].t + 0.02, x)));
    return keys.map((k, n) => (n === i ? { ...k, t, v: speedOfY(y) } : k));
  }
  const removeKey = (keys, i) => (i > 0 && i < keys.length - 1 ? keys.filter((_, n) => n !== i) : keys);

  globalThis.KRamp = { SPEED, PRESETS, clean, speedAt, pieces, slice, FLAT, graphY, speedOfY, hit, addKey, moveKey, removeKey };
})();
