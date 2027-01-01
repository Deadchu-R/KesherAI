// Keyframes for a text over the video, as pure functions (no page, no clock): its opacity, size and place over time,
// eased between keys, like CapCut's and Premiere's text keyframes. packages/core/src/video-textkeys.ts is the
// export's copy (a test keeps the two the same). Key times are seconds from the text's own start, so moving the text
// moves its keys with it. Needs keyframes.js (KKeyframes) for the curve maths.
(function () {
  "use strict";

  /** What each curve may hold: [min, max, value when not animated]. o = opacity, s = size, x / y = place (share of the frame). */
  const RANGES = { o: [0, 1, 1], s: [0.1, 4, 1], x: [-1, 1, 0], y: [-1, 1, 0] };
  /** The curves in the order the inspector lists them. */
  const PROPS = ["o", "s", "x", "y"];
  /** The eases a key may carry: linear (the default, so old saved projects read as before), ease-in, ease-out,
   * ease-in-out or step. Unknown values fall back to linear. */
  const EASES = ["linear", "ease-in", "ease-out", "ease-in-out", "step"];

  /** The eased share of the way from `a` to `b` at fraction `u` (0..1) of the stretch, for the key's ease. */
  function easedShare(ease, u) {
    if (ease === "ease-in") return u * u;
    if (ease === "ease-out") return 1 - (1 - u) * (1 - u);
    if (ease === "ease-in-out") return u * u * (3 - 2 * u);
    return u;
  }

  /** Safe keys of one curve from anything saved: finite numbers only, value kept between `min` and `max`, sorted by
   * time, keys of the same moment merged (the later one wins), at most 64. Unknown eases become `linear`. */
  function cleanCurve(given, min, max) {
    if (!Array.isArray(given)) return [];
    const out = [];
    for (const g of given.slice(0, 256)) {
      const t = typeof g?.t === "number" && Number.isFinite(g.t) ? g.t : null;
      const v = typeof g?.v === "number" && Number.isFinite(g.v) ? g.v : null;
      if (t === null || v === null || t < 0 || t > 86_400) continue;
      const key = { t: Math.round(t * 1000) / 1000, v: Math.round(Math.min(max, Math.max(min, v)) * 1000) / 1000 };
      if (EASES.includes(g.ease) && g.ease !== "linear") key.ease = g.ease;
      out.push(key);
    }
    out.sort((a, b) => a.t - b.t);
    const merged = [];
    for (const k of out) {
      if (merged.length && k.t - merged[merged.length - 1].t < 0.04) merged[merged.length - 1] = k;
      else merged.push(k);
    }
    return merged.slice(0, 64);
  }

  /** Safe keys from anything saved: values in range, eased, inside the text's time, a curve that does nothing dropped. */
  function clean(given, duration) {
    const g = given && typeof given === "object" ? given : {};
    const out = {};
    for (const p of PROPS) {
      const [min, max, rest] = RANGES[p];
      const keys = cleanCurve(g[p], min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration);
      if (keys.some((k) => k.v !== rest)) out[p] = keys;
    }
    return out;
  }

  /** How the text looks `rel` seconds after its start: { o, s, x, y }. */
  function at(keys, rel) {
    const v = (p) => {
      const ks = keys?.[p] ?? [];
      if (!ks.length) return RANGES[p][2];
      if (rel <= ks[0].t) return ks[0].v;
      const last = ks[ks.length - 1];
      if (rel >= last.t) return last.v;
      let i = 0;
      while (ks[i + 1].t <= rel) i++;
      const a = ks[i], b = ks[i + 1];
      if (a.ease === "step") return a.v;
      return a.v + (b.v - a.v) * easedShare(a.ease, (rel - a.t) / (b.t - a.t));
    };
    return { o: v("o"), s: v("s"), x: v("x"), y: v("y") };
  }

  /** The keys with one curve's key set at `rel` (a new key, or the one within 0.04 s moved to this value). Returns new keys. */
  function setKey(keys, prop, rel, value, duration) {
    const [min, max] = RANGES[prop];
    const cur = (keys?.[prop] ?? []).map((k) => ({ t: k.t, v: k.v, ...(k.ease ? { ease: k.ease } : {}) }));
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

  globalThis.KTextKeys = { RANGES, PROPS, EASES, clean, at, setKey, removeKey, hasKeyAt };
})();
