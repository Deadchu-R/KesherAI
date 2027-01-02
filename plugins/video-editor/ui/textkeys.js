// Keyframes for a text over the video, as pure functions (no page, no clock): its opacity, size and place over time,
// straight lines between keys, like CapCut's and Premiere's text keyframes. packages/core/src/video-textkeys.ts is the
// export's copy (a test keeps the two the same). Key times are seconds from the text's own start, so moving the text
// moves its keys with it. Needs keyframes.js (KKeyframes) for the curve maths.
(function () {
  "use strict";

  /** What each curve may hold: [min, max, value when not animated]. o = opacity, s = size, x / y = place (share of the frame). */
  const RANGES = { o: [0, 1, 1], s: [0.1, 4, 1], x: [-1, 1, 0], y: [-1, 1, 0] };
  /** The curves in the order the inspector lists them. */
  const PROPS = ["o", "s", "x", "y"];
  /** The easings a key may carry (none or "linear" is a straight line): the way from that key to the next. */
  const EASES = ["ease-in", "ease-out", "ease-in-out", "hold"];
  /** A segment of ease-in / ease-out is cut in this many straight pieces (same number as in the export). */
  const STEPS = 16;

  /** Safe keys from anything saved: values in range, straight lines, inside the text's time, a curve that does nothing dropped. */
  function clean(given, duration) {
    const g = given && typeof given === "object" ? given : {};
    const out = {};
    for (const p of PROPS) {
      const [min, max, rest] = RANGES[p];
      // KKeyframes.clean knows only "ease" and "hold", so the text easings are read from what was saved, by key time.
      const eases = new Map();
      if (Array.isArray(g[p])) for (const r of g[p]) if (typeof r?.t === "number" && EASES.includes(r.ease)) eases.set(Math.round(r.t * 1000) / 1000, r.ease);
      const keys = globalThis.KKeyframes.clean(g[p], min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration).map((k) => (eases.has(k.t) ? { t: k.t, v: k.v, ease: eases.get(k.t) } : { t: k.t, v: k.v }));
      if (keys.some((k) => k.v !== rest)) out[p] = keys;
    }
    return out;
  }

  /**
   * The curve as KKeyframes keys: "ease-in-out" and "hold" are its own, "ease-in" and "ease-out" are cut in straight
   * pieces. Same as plain() in packages/core/src/video-textkeys.ts, so the preview matches the export.
   */
  function plain(keys) {
    const out = [];
    (keys ?? []).forEach((k, i) => {
      const b = keys[i + 1];
      if (k.ease === "hold") out.push({ t: k.t, v: k.v, ease: "hold" });
      else if (k.ease === "ease-in-out") out.push({ t: k.t, v: k.v, ease: "ease" });
      else if ((k.ease === "ease-in" || k.ease === "ease-out") && b) {
        for (let j = 0; j < STEPS; j++) {
          const u = j / STEPS;
          const w = k.ease === "ease-in" ? u * u : 1 - (1 - u) * (1 - u);
          out.push({ t: k.t + (b.t - k.t) * u, v: k.v + (b.v - k.v) * w });
        }
      } else out.push({ t: k.t, v: k.v });
    });
    return out;
  }

  /** How the text looks `rel` seconds after its start: { o, s, x, y }. */
  function at(keys, rel) {
    const v = (p) => globalThis.KKeyframes.valueAt(plain(keys?.[p]), rel, RANGES[p][2]);
    return { o: v("o"), s: v("s"), x: v("x"), y: v("y") };
  }

  /** The keys with one curve's key set at `rel` (a new key, or the one within 0.04 s moved to this value). Returns new keys. */
  function setKey(keys, prop, rel, value, duration) {
    const [min, max] = RANGES[prop];
    const cur = (keys?.[prop] ?? []).map((k) => ({ ...k }));
    const t = Math.min(Math.max(0, rel), Number.isFinite(duration) ? duration : rel);
    const next = [...cur.filter((k) => Math.abs(k.t - t) >= 0.04), { t, v: Math.min(max, Math.max(min, value)) }];
    return clean({ ...keys, [prop]: next }, duration);
  }

  /** The keys without the key of `prop` nearest to `rel` (within 0.2 s); the whole curve goes when it was the last. */
  function removeKey(keys, prop, rel, duration) {
    const cur = keys?.[prop] ?? [];
    let at = -1, best = 0.2;
    cur.forEach((k, i) => { const d = Math.abs(k.t - rel); if (d <= best) { best = d; at = i; } });
    if (at < 0) return clean(keys, duration);
    const next = cur.filter((_, i) => i !== at);
    const rest = { ...keys };
    delete rest[prop];
    return clean(next.length ? { ...rest, [prop]: next } : rest, duration);
  }

  /** Whether any curve has a key within 0.2 s of `rel` (the inspector shows the key button lit). */
  const hasKeyAt = (keys, prop, rel) => (keys?.[prop] ?? []).some((k) => Math.abs(k.t - rel) <= 0.2);

  globalThis.KTextKeys = { RANGES, PROPS, clean, at, setKey, removeKey, hasKeyAt };
})();
