// The 3D editor's keyframe animation as pure logic (no three.js, no DOM): each part keeps a sorted list of keys
// (a time and a pose: position, rotation in degrees, scale, and how to reach the next key). The timeline in
// editor.js sets keys, scrubs and plays through `sampleKeys`; the tests (packages/core/src/animation.test.ts) run the same file.
//
// Blender's Dope Sheet and Spline's timeline were the models: a key is a snapshot of the part's own transform at a
// time, the pose between two keys is interpolated with the easing of the earlier key, and before the first / after the
// last key the part holds that key. The keys live on the part (userData.anim) so undo, versions and the chat see them.

/** The easings a key can leave with: "linear", "ease" (smooth start and end), "in", "out", "hold" (jump at the next key). */
export const EASES = ["linear", "ease", "in", "out", "hold"];
/** Limits that keep a clip from freezing a phone, and values from untrusted data in a sane range (seconds, units, degrees). */
export const LIMITS = { duration: [0.1, 120], keys: 200, pos: [-1e6, 1e6], rot: [-36000, 36000], scale: [-1e4, 1e4] };
/** Times are kept to a thousandth of a second, so two keys "at the same time" really are the same key. */
export const roundTime = (t) => Math.round(t * 1000) / 1000;

const clamp = (v, [lo, hi], fallback) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const vec = (a, range, fallback) => [0, 1, 2].map((i) => clamp(Number(Array.isArray(a) ? a[i] : undefined), range, fallback[i]));
/** A key's time must be in the clip's range. */
const keyTime = (t) => roundTime(clamp(Number(t), [0, LIMITS.duration[1]], 0));

/** One key from untrusted data: only known fields, in range; null when it is no key. */
export function cleanKey(k) {
  if (!k || typeof k !== "object" || !Number.isFinite(Number(k.t))) return null;
  return {
    t: keyTime(k.t),
    p: vec(k.p, LIMITS.pos, [0, 0, 0]),
    r: vec(k.r, LIMITS.rot, [0, 0, 0]),
    s: vec(k.s, LIMITS.scale, [1, 1, 1]),
    e: EASES.includes(k.e) ? k.e : "ease",
  };
}

/** A list of keys from saved or model-made data: bad entries dropped, sorted by time, one key per time (the last wins), capped. Never throws. */
export function restoreKeys(data) {
  const list = typeof data === "string" ? safeParse(data) : data;
  if (!Array.isArray(list)) return [];
  const byTime = new Map();
  for (const k of list.map(cleanKey)) if (k) byTime.set(k.t, k);
  return [...byTime.values()].sort((a, b) => a.t - b.t).slice(0, LIMITS.keys);
}
function safeParse(text) { try { return JSON.parse(text); } catch { return []; } }

/** New list with a key at `t` (replacing the one already there). `pose` is { p, r, s }; `ease` keeps the old key's easing or "ease". */
export function setKey(keys, t, pose, ease) {
  const time = keyTime(t);
  const old = keys.find((k) => k.t === time);
  const k = cleanKey({ ...pose, t: time, e: ease ?? old?.e ?? "ease" });
  if (!k) return keys;
  const rest = keys.filter((x) => x.t !== time);
  return rest.length >= LIMITS.keys ? keys : [...rest, k].sort((a, b) => a.t - b.t);
}
/** New list without the key at `t` (the same list when there is none). */
export function removeKey(keys, t) {
  const time = keyTime(t);
  return keys.some((k) => k.t === time) ? keys.filter((k) => k.t !== time) : keys;
}
/** New list with the key at `from` moved to time `to` (it replaces a key already there); the same list when there is none or nothing moves. */
export function moveKey(keys, from, to) {
  const a = keyTime(from), b = keyTime(to);
  const k = keys.find((x) => x.t === a);
  if (!k || a === b) return keys;
  return [...keys.filter((x) => x.t !== a && x.t !== b), { ...k, t: b }].sort((x, y) => x.t - y.t);
}
/** New list with the easing of the key at `t` changed (unknown easings are ignored). */
export const setEase = (keys, t, ease) => (EASES.includes(ease) ? keys.map((k) => (k.t === keyTime(t) ? { ...k, e: ease } : k)) : keys);

/** The easing curve: maps 0..1 to 0..1 (a "hold" key stays at 0 until the next key). */
export function easeAt(kind, u) {
  const x = Math.min(1, Math.max(0, u));
  if (kind === "hold") return x >= 1 ? 1 : 0;
  if (kind === "ease") return x * x * (3 - 2 * x);
  if (kind === "in") return x * x;
  if (kind === "out") return x * (2 - x);
  return x;
}

/** The pose { p, r, s } of a part at time `t`, or null when it has no keys. Before the first key and after the last it holds that key. */
export function sampleKeys(keys, t) {
  if (!keys?.length) return null;
  const first = keys[0], last = keys[keys.length - 1];
  const pick = (k) => ({ p: [...k.p], r: [...k.r], s: [...k.s] });
  if (t <= first.t) return pick(first);
  if (t >= last.t) return pick(last);
  let i = 0;
  while (keys[i + 1].t <= t) i++;
  const a = keys[i], b = keys[i + 1];
  const u = easeAt(a.e, (t - a.t) / (b.t - a.t));
  const mix = (x, y) => x.map((v, j) => v + (y[j] - v) * u);
  return { p: mix(a.p, b.p), r: mix(a.r, b.r), s: mix(a.s, b.s) };
}

/** The clip's length: the longer of the length chosen and the last key of any part (`lists` = every part's keys). */
export function clipDuration(chosen, lists) {
  const last = Math.max(0, ...lists.map((ks) => ks?.[ks.length - 1]?.t ?? 0));
  return roundTime(Math.max(clamp(Number(chosen), LIMITS.duration, 2), last, LIMITS.duration[0]));
}
/** The time of the nearest key after (dir 1) or before (dir -1) `t` in any of the lists; `t` itself when there is none. */
export function neighbourKey(lists, t, dir) {
  const times = lists.flatMap((ks) => ks.map((k) => k.t)).filter((x) => (dir > 0 ? x > t + 1e-6 : x < t - 1e-6));
  return times.length ? (dir > 0 ? Math.min(...times) : Math.max(...times)) : t;
}
/** The playhead after `dt` seconds of play: loops back to 0 (or stops at the end); `done` is true when it stopped. */
export function advance(t, dt, duration, loop) {
  const n = t + dt;
  if (n < duration) return { t: n, done: false };
  return loop ? { t: duration > 0 ? n % duration : 0, done: false } : { t: duration, done: true };
}
/** The time as text: seconds with two decimals ("1.50 s"). */
export const timeLabel = (t) => `${(Number(t) || 0).toFixed(2)} s`;

/** The chat model's messages for "animate it from words": it answers with the whole new list of keys as JSON. */
export function animationChatMessages(keys, words, duration) {
  const system = `You animate one 3D part with keyframes. A key is {"t": seconds 0-${LIMITS.duration[1]}, "p":[x,y,z] position, "r":[x,y,z] rotation in degrees, "s":[x,y,z] scale, "e": one of ${EASES.join("|")}}. `
    + `The pose holds before the first key and after the last; between keys it is interpolated with the easing of the earlier key. The clip is ${duration} s long. Answer only JSON: {"keys":[...]} with the whole new list.`;
  return [{ role: "system", content: system }, { role: "user", content: `Current: ${JSON.stringify(keys)}\nRequest: ${String(words).slice(0, 500)}` }];
}
/** The new list of keys from the model's reply (cleaned like any restore), or undefined when the reply holds none. */
export function parseAnimationReply(text) {
  const s = String(text ?? "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return undefined;
  try {
    const j = JSON.parse(s.slice(a, b + 1));
    return Array.isArray(j?.keys) ? restoreKeys(j.keys) : undefined;
  } catch { return undefined; }
}
