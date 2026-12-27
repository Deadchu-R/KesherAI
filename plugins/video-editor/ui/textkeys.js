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

  /** Per-key eases (the way from this key to the next one); a key without one is linear, as old projects were. */
  const EASES = ["linear", "in", "out", "inout"];
  /** The motion presets: a bob added to the text's place down (share of the frame height). */
  const MOTIONS = ["wave", "bounce"];
  const WAVE = { amp: 0.03, hz: 1.5 }, BOUNCE = { amp: 0.08, hz: 1 };
  const shape = (e, u) => (e === "in" ? u * u : e === "out" ? 1 - (1 - u) * (1 - u) : e === "inout" ? (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u)) : u);
  /** The extra place down of a motion preset `rel` seconds in (0 for none). */
  function motionY(m, rel) {
    if (m === "wave") return WAVE.amp * Math.sin(2 * Math.PI * WAVE.hz * rel);
    if (m === "bounce") return -BOUNCE.amp * Math.abs(Math.sin(Math.PI * BOUNCE.hz * rel));
    return 0;
  }
  /** The value of one eased curve at `t`. */
  function valueAt(keys, t, rest) {
    if (!keys?.length) return rest;
    if (t <= keys[0].t) return keys[0].v;
    const last = keys[keys.length - 1];
    if (t >= last.t) return last.v;
    let i = 0;
    while (keys[i + 1].t <= t) i++;
    const a = keys[i], b = keys[i + 1];
    return a.v + (b.v - a.v) * shape(a.ease, (t - a.t) / (b.t - a.t));
  }

  /** Safe keys from anything saved: values in range, a known ease or straight lines, inside the text's time, a curve that does nothing dropped. */
  function clean(given, duration) {
    const g = given && typeof given === "object" ? given : {};
    const out = {};
    for (const p of PROPS) {
      const [min, max, rest] = RANGES[p];
      const src = Array.isArray(g[p]) ? g[p] : [];
      const keys = globalThis.KKeyframes.clean(src, min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration).map((k) => {
        const e = src.filter((o) => o && Math.round(o.t * 1000) / 1000 === k.t).map((o) => o.ease).filter((x) => x === "in" || x === "out" || x === "inout").pop();
        return e ? { t: k.t, v: k.v, ease: e } : { t: k.t, v: k.v };
      });
      if (keys.some((k) => k.v !== rest)) out[p] = keys;
    }
    if (MOTIONS.includes(g.m)) out.m = g.m;
    return out;
  }

  /** How the text looks `rel` seconds after its start: { o, s, x, y }. */
  function at(keys, rel) {
    const v = (p) => valueAt(keys?.[p], rel, RANGES[p][2]);
    return { o: v("o"), s: v("s"), x: v("x"), y: v("y") + motionY(keys?.m, rel) };
  }

  /** The keys with the ease of the key of `prop` nearest to `rel` (within 0.2 s) set; "linear" clears it. */
  function setEase(keys, prop, rel, ease, duration) {
    const cur = keys?.[prop] ?? [];
    let at = -1, best = 0.2;
    cur.forEach((k, i) => { const d = Math.abs(k.t - rel); if (d <= best) { best = d; at = i; } });
    if (at < 0 || !EASES.includes(ease)) return clean(keys, duration);
    const next = cur.map((k, i) => (i !== at ? k : ease === "linear" ? { t: k.t, v: k.v } : { t: k.t, v: k.v, ease }));
    return clean({ ...keys, [prop]: next }, duration);
  }

  /** The keys with a motion preset ("wave", "bounce"; anything else clears it). */
  function setMotion(keys, motion, duration) {
    const rest = { ...keys };
    delete rest.m;
    return clean(MOTIONS.includes(motion) ? { ...rest, m: motion } : rest, duration);
  }

  /** The ease of the key of `prop` nearest to `rel` (within 0.2 s), "linear" when none. */
  function easeAt(keys, prop, rel) {
    const k = (keys?.[prop] ?? []).find((x) => Math.abs(x.t - rel) <= 0.2);
    return k?.ease ?? "linear";
  }

  /** The keys with one curve's key set at `rel` (a new key, or the one within 0.04 s moved to this value). Returns new keys. */
  function setKey(keys, prop, rel, value, duration) {
    const [min, max] = RANGES[prop];
    const cur = (keys?.[prop] ?? []).map((k) => ({ ...k }));
    const t = Math.min(Math.max(0, rel), Number.isFinite(duration) ? duration : rel);
    const old = cur.find((k) => Math.abs(k.t - t) < 0.04);
    const next = [...cur.filter((k) => Math.abs(k.t - t) >= 0.04), { t, v: Math.min(max, Math.max(min, value)), ...(old?.ease ? { ease: old.ease } : {}) }];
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

  globalThis.KTextKeys = { RANGES, PROPS, EASES, MOTIONS, clean, at, setKey, removeKey, setEase, setMotion, easeAt, hasKeyAt };
})();
