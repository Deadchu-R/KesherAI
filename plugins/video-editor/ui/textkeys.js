// Keyframes for a text over the video, as pure functions (no page, no clock): its opacity, size and place over time,
// straight lines between keys unless a key has an ease, like CapCut's and Premiere's text keyframes. packages/core/src/video-textkeys.ts is the
// export's copy (a test keeps the two the same). Key times are seconds from the text's own start, so moving the text
// moves its keys with it. Needs keyframes.js (KKeyframes) for the curve maths.
(function () {
  "use strict";

  /** What each curve may hold: [min, max, value when not animated]. o = opacity, s = size, x / y = place (share of the frame). */
  const RANGES = { o: [0, 1, 1], s: [0.1, 4, 1], x: [-1, 1, 0], y: [-1, 1, 0] };
  /** The curves in the order the inspector lists them. */
  const PROPS = ["o", "s", "x", "y"];

  /** The ways from one key to the next: "linear" (default, not saved), in, out, in-out, hold. "ease" (colour keys' name) reads as "inout". */
  const EASES = ["linear", "in", "out", "inout", "hold"];
  const easeOf = (e) => (e === "ease" ? "inout" : EASES.includes(e) && e !== "linear" ? e : undefined);
  /** The share of the way after the share u of the time (the export's weight(), the same maths). */
  const weight = (ease, u) => (ease === "in" ? u * u : ease === "out" ? u * (2 - u) : ease === "inout" ? u * u * (3 - 2 * u) : u);

  /** One curve cleaned, keeping the eases (the shared cleaner drops the ones it does not know; they are put back by time). */
  function cleanCurve(given, min, max) {
    const eases = new Map();
    if (Array.isArray(given)) for (const g of given) { const e = easeOf(g?.ease); if (e && typeof g?.t === "number") eases.set(Math.round(g.t * 1000) / 1000, e); }
    return globalThis.KKeyframes.clean(given, min, max).map((k) => (eases.has(k.t) ? { t: k.t, v: k.v, ease: eases.get(k.t) } : { t: k.t, v: k.v }));
  }

  /** The value of a curve at rel. */
  function valueAt(keys, rel, fallback) {
    if (!keys?.length) return fallback;
    if (rel <= keys[0].t) return keys[0].v;
    const last = keys[keys.length - 1];
    if (rel >= last.t) return last.v;
    let i = 0;
    while (keys[i + 1].t <= rel) i++;
    const a = keys[i], b = keys[i + 1];
    if (a.ease === "hold") return a.v;
    return a.v + (b.v - a.v) * weight(a.ease, (rel - a.t) / (b.t - a.t));
  }

  /** Safe keys from anything saved: values in range, straight lines, inside the text's time, a curve that does nothing dropped. */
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
    const v = (p) => valueAt(keys?.[p], rel, RANGES[p][2]);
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

  /** The keys with the ease of the key of `prop` nearest to `rel` (within 0.2 s) set; "linear" removes it. Returns new keys. */
  function setEase(keys, prop, rel, ease, duration) {
    const cur = keys?.[prop] ?? [];
    let at = -1, best = 0.2;
    cur.forEach((k, i) => { const d = Math.abs(k.t - rel); if (d <= best) { best = d; at = i; } });
    if (at < 0) return clean(keys, duration);
    const next = cur.map((k, i) => { if (i !== at) return k; const rest = { t: k.t, v: k.v }; return easeOf(ease) ? { ...rest, ease: easeOf(ease) } : rest; });
    return clean({ ...keys, [prop]: next }, duration);
  }

  /** Whether any curve has a key within 0.2 s of `rel` (the inspector shows the key button lit). */
  const hasKeyAt = (keys, prop, rel) => (keys?.[prop] ?? []).some((k) => Math.abs(k.t - rel) <= 0.2);

  globalThis.KTextKeys = { RANGES, PROPS, EASES, clean, at, setKey, removeKey, setEase, hasKeyAt };
})();
