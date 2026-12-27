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

  /** Per-key easing for the stretch from that key to the next, stored on key.easing. A key without it is a straight line. */
  const EASINGS = {
    linear: (u) => u,
    in: (u) => u * u,
    out: (u) => 1 - (1 - u) * (1 - u),
    inout: (u) => (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u)),
    wave: (u) => u + 0.15 * Math.sin(2 * Math.PI * u),
    bounce: (u) => 1 - (1 - u) * (1 - u) * Math.cos(2.5 * Math.PI * u),
  };
  const EASING_NAMES = Object.keys(EASINGS);
  const goodEasing = (e) => typeof e === "string" && e !== "linear" && EASING_NAMES.includes(e);
  const withEasing = (key, easing) => (goodEasing(easing) ? { ...key, easing } : key);

  /** The eased progress for u in 0..1 (an unknown or missing name is linear). */
  const ease = (name, u) => (EASING_NAMES.includes(name) ? EASINGS[name] : EASINGS.linear)(u);

  /** One curve at `t`: straight between keys, or eased by the earlier key's easing; held outside the keys; kept in range. */
  function valueAt(keys, t, min, max, fallback) {
    if (!keys?.length) return fallback;
    if (t <= keys[0].t) return keys[0].v;
    const last = keys[keys.length - 1];
    if (t >= last.t) return last.v;
    let i = 0;
    while (keys[i + 1].t <= t) i++;
    const a = keys[i], b = keys[i + 1];
    const u = (t - a.t) / (b.t - a.t);
    return Math.min(max, Math.max(min, a.v + (b.v - a.v) * ease(a.easing, u)));
  }

  /** The saved easing of the key nearest to `t` (cleaning rounds times), or undefined. */
  function savedEasing(list, t) {
    let best, d = 0.01;
    for (const k of Array.isArray(list) ? list : []) {
      const e = Math.abs(Number(k?.t) - t);
      if (e <= d && goodEasing(k.easing)) { best = k.easing; d = e; }
    }
    return best;
  }

  /** Safe keys from anything saved: values in range, eased or straight lines, inside the text's time, a curve that does nothing dropped. */
  function clean(given, duration) {
    const g = given && typeof given === "object" ? given : {};
    const out = {};
    for (const p of PROPS) {
      const [min, max, rest] = RANGES[p];
      const keys = globalThis.KKeyframes.clean(g[p], min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration).map((k) => withEasing({ t: k.t, v: k.v }, savedEasing(g[p], k.t)));
      if (keys.some((k) => k.v !== rest)) out[p] = keys;
    }
    return out;
  }

  /** How the text looks `rel` seconds after its start: { o, s, x, y }. */
  function at(keys, rel) {
    const v = (p) => valueAt(keys?.[p], rel, RANGES[p][0], RANGES[p][1], RANGES[p][2]);
    return { o: v("o"), s: v("s"), x: v("x"), y: v("y") };
  }

  /** The keys with one curve's key set at `rel` (a new key, or the one within 0.04 s moved to this value). Returns new keys. */
  function setKey(keys, prop, rel, value, duration, easing) {
    const [min, max] = RANGES[prop];
    const cur = (keys?.[prop] ?? []).map((k) => withEasing({ t: k.t, v: k.v }, k.easing));
    const t = Math.min(Math.max(0, rel), Number.isFinite(duration) ? duration : rel);
    const next = [...cur.filter((k) => Math.abs(k.t - t) >= 0.04), withEasing({ t, v: Math.min(max, Math.max(min, value)) }, easing)];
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

  globalThis.KTextKeys = { RANGES, PROPS, EASING_NAMES, ease, clean, at, setKey, removeKey, hasKeyAt };
})();
