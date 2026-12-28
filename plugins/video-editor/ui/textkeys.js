// Keyframes for a text over the video, as pure functions (no page, no clock): its opacity, size and place over time,
// eased between keys, like CapCut's and Premiere's text keyframes. packages/core/src/video-textkeys.ts is the
// export's copy (a test keeps the two the same). Key times are seconds from the text's own start, so moving the text
// moves its keys with it. Each key carries the easing to the next key: "linear" (default, so old projects look the
// same), "in", "out", "inout" or "step". Needs keyframes.js (KKeyframes) for the curve maths.
(function () {
  "use strict";

  /** What each curve may hold: [min, max, value when not animated]. o = opacity, s = size, x / y = place (share of the frame). */
  const RANGES = { o: [0, 1, 1], s: [0.1, 4, 1], x: [-1, 1, 0], y: [-1, 1, 0] };
  /** The curves in the order the inspector lists them. */
  const PROPS = ["o", "s", "x", "y"];

  /** The easings a key may carry to the next key. */
  const EASES = ["linear", "in", "out", "inout", "step"];
  /** The eased share of a stretch: `u` is 0 at the key and 1 at the next one. */
  function easeShare(ease, u) {
    if (ease === "in") return u * u;
    if (ease === "out") return 1 - (1 - u) * (1 - u);
    if (ease === "inout") return u < 0.5 ? 2 * u * u : 1 - ((-2 * u + 2) ** 2) / 2;
    if (ease === "step") return 0;
    return u;
  }

  /** Safe keys from anything saved: values in range, easing kept, inside the text's time, a curve that does nothing dropped. */
  function clean(given, duration) {
    const g = given && typeof given === "object" ? given : {};
    const out = {};
    for (const p of PROPS) {
      const [min, max, rest] = RANGES[p];
      // KKeyframes.clean keeps only its own eases, so re-attach the text easing by rounded time (later key wins).
      const byTime = new Map();
      if (Array.isArray(g[p])) for (const k of g[p]) {
        if (typeof k?.t === "number" && Number.isFinite(k.t) && EASES.includes(k.ease)) byTime.set(Math.round(k.t * 1000) / 1000, k.ease);
      }
      const keys = globalThis.KKeyframes.clean(g[p], min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration).map((k) => ({ t: k.t, v: k.v, ...(byTime.get(k.t) && byTime.get(k.t) !== "linear" ? { ease: byTime.get(k.t) } : {}) }));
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
      return a.v + (b.v - a.v) * easeShare(a.ease, (rel - a.t) / (b.t - a.t));
    };
    return { o: v("o"), s: v("s"), x: v("x"), y: v("y") };
  }

  /** The keys with one curve's key set at `rel` (a new key, or the one within 0.04 s moved to this value). Returns new keys. */
  function setKey(keys, prop, rel, value, duration, ease) {
    const [min, max] = RANGES[prop];
    const cur = (keys?.[prop] ?? []).map((k) => ({ t: k.t, v: k.v, ...(k.ease && k.ease !== "linear" ? { ease: k.ease } : {}) }));
    const t = Math.min(Math.max(0, rel), Number.isFinite(duration) ? duration : rel);
    const next = [...cur.filter((k) => Math.abs(k.t - t) >= 0.04), { t, v: Math.min(max, Math.max(min, value)), ...(EASES.includes(ease) && ease !== "linear" ? { ease } : {}) }];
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

  globalThis.KTextKeys = { RANGES, PROPS, EASES, easeShare, clean, at, setKey, removeKey, hasKeyAt };
})();
