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

  /** Safe keys from anything saved: values in range, straight lines, inside the text's time, a curve that does nothing dropped. */
  function clean(given, duration, keep) {
    const g = given && typeof given === "object" ? given : {};
    const out = {};
    for (const p of PROPS) {
      const [min, max, rest] = RANGES[p];
      const keys = globalThis.KKeyframes.clean(g[p], min, max, globalThis.KKeyframes.TEXT_EASES).filter((k) => !Number.isFinite(duration) || k.t <= duration);
      // `keep` is the curve being edited: a first key at the rest value stays (the next key makes the curve move, and its ease with it).
      if (keys.length && (p === keep || keys.some((k) => k.v !== rest))) out[p] = keys;
    }
    return out;
  }

  /** How the text looks `rel` seconds after its start: { o, s, x, y }. */
  function at(keys, rel) {
    const v = (p) => globalThis.KKeyframes.valueAt(keys?.[p], rel, RANGES[p][2]);
    return { o: v("o"), s: v("s"), x: v("x"), y: v("y") };
  }

  /** The eases a key may have, in the order the inspector lists them. */
  const EASES = globalThis.KKeyframes.TEXT_EASES;

  /** The keys with one curve's key set at `rel` (a new key, or the one within 0.04 s moved to this value, keeping its ease). Returns new keys. */
  function setKey(keys, prop, rel, value, duration) {
    const [min, max] = RANGES[prop];
    const cur = (keys?.[prop] ?? []).map((k) => ({ ...k }));
    const t = Math.min(Math.max(0, rel), Number.isFinite(duration) ? duration : rel);
    const old = cur.find((k) => Math.abs(k.t - t) < 0.04);
    const key = { t, v: Math.min(max, Math.max(min, value)), ...(old?.ease ? { ease: old.ease } : {}) };
    const next = [...cur.filter((k) => k !== old), key];
    return clean({ ...keys, [prop]: next }, duration, prop);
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

  /** The keys with the key of `prop` nearest to `rel` (within 0.2 s) given another ease ("linear" clears it). Returns new keys. */
  function setEase(keys, prop, rel, ease, duration) {
    const cur = keys?.[prop] ?? [];
    let at = -1, best = 0.2;
    cur.forEach((k, i) => { const d = Math.abs(k.t - rel); if (d <= best) { best = d; at = i; } });
    if (at < 0 || !EASES.includes(ease)) return clean(keys, duration);
    const next = cur.map((k, i) => (i !== at ? k : ease === "linear" ? { t: k.t, v: k.v } : { ...k, ease }));
    return clean({ ...keys, [prop]: next }, duration, prop);
  }

  /** The ease of the key of `prop` nearest to `rel` (within 0.2 s), "linear" when none. */
  function easeAt(keys, prop, rel) {
    const near = (keys?.[prop] ?? []).filter((k) => Math.abs(k.t - rel) <= 0.2).sort((a, b) => Math.abs(a.t - rel) - Math.abs(b.t - rel))[0];
    return near?.ease ?? "linear";
  }

  /** Whether any curve has a key within 0.2 s of `rel` (the inspector shows the key button lit). */
  const hasKeyAt = (keys, prop, rel) => (keys?.[prop] ?? []).some((k) => Math.abs(k.t - rel) <= 0.2);

  globalThis.KTextKeys = { RANGES, PROPS, EASES, clean, setEase, easeAt, at, setKey, removeKey, hasKeyAt };
})();
