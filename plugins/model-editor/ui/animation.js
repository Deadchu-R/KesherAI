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

/**
 * The easing curve as an SVG path in a `w` x `h` box (time left to right, 0 at the bottom, 1 at the top), for the little
 * picture on each easing button of the curve editor. "hold" is a step: flat, then a jump at the end.
 */
export function easePath(kind, w, h, n = 24) {
  const pad = 3, iw = w - 2 * pad, ih = h - 2 * pad;
  const pts = Array.from({ length: n + 1 }, (_, i) => [i / n, easeAt(kind, i / n)]);
  if (kind === "hold") pts.splice(n, 0, [1 - 1e-6, 0]); // the jump is straight up at the very end
  return pts.map(([x, y], i) => `${i ? "L" : "M"}${(pad + x * iw).toFixed(1)} ${(pad + (1 - y) * ih).toFixed(1)}`).join(" ");
}

/** The nine numbers of a pose the curve editor can draw: position, rotation (degrees) and scale on each axis. */
export const CHANNELS = ["px", "py", "pz", "rx", "ry", "rz", "sx", "sy", "sz"];
/** One channel of a pose ({ p, r, s }): "px" is `p[0]`, "rz" is `r[2]`, "sy" is `s[1]`; 0 for an unknown name. */
export function channelValue(pose, ch) {
  const part = { p: pose?.p, r: pose?.r, s: pose?.s }[ch?.[0]];
  const i = "xyz".indexOf(ch?.[1]);
  return part && i >= 0 && Number.isFinite(part[i]) ? part[i] : 0;
}

/**
 * The drawing of one channel's curve for the curve editor (Blender's Graph Editor, kept simple): a path through the clip
 * as the player plays it (each key's own easing between the keys, a hold as a step), and a dot for every key with its
 * easing. The box is `w` x `h`; time runs left to right over `duration`, the value's range is fitted into the height.
 * @param {object[]} keys the part's keys (cleaned)
 * @param {string} ch one of CHANNELS
 * @param {number} duration the clip's length, seconds
 * @param {number} w
 * @param {number} h
 * @returns {{path:string, dots:{t:number,x:number,y:number,e:string}[], lo:number, hi:number}|null} null when there are no keys
 */
export function curveGraph(keys, ch, duration, w, h, n = 96) {
  if (!keys?.length || !(duration > 0)) return null;
  // Sample times: evenly spread, plus every key, plus just before a key that follows a "hold" (so the step is straight).
  const times = new Set(Array.from({ length: n + 1 }, (_, i) => roundTime((i / n) * duration)));
  keys.forEach((k, i) => { if (k.t <= duration) times.add(k.t); if (k.e === "hold" && keys[i + 1] && keys[i + 1].t <= duration) times.add(Math.round((keys[i + 1].t - 0.0005) * 1e4) / 1e4); });
  const ts = [...times].sort((a, b) => a - b);
  const vals = ts.map((t) => channelValue(sampleKeys(keys, t), ch));
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const pad = 6, ih = h - 2 * pad;
  const X = (t) => (t / duration) * w, Y = (v) => pad + (1 - (v - lo) / (hi - lo)) * ih;
  const path = ts.map((t, i) => `${i ? "L" : "M"}${X(t).toFixed(1)} ${Y(vals[i]).toFixed(1)}`).join(" ");
  const dots = keys.filter((k) => k.t <= duration).map((k) => ({ t: k.t, x: X(k.t), y: Y(channelValue(k, ch)), e: k.e }));
  return { path, dots, lo, hi };
}

/** A rotation as a unit quaternion [x, y, z, w] from Euler degrees in three.js's default "XYZ" order (what a key stores). */
export function eulerToQuat([rx, ry, rz]) {
  const h = Math.PI / 360, [sx, sy, sz] = [rx, ry, rz].map((v) => Math.sin(v * h)), [cx, cy, cz] = [rx, ry, rz].map((v) => Math.cos(v * h));
  return [sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz, cx * cy * sz + sx * sy * cz, cx * cy * cz - sx * sy * sz];
}
/** Euler degrees ("XYZ" order, y within -90..90) from a quaternion; the way back of `eulerToQuat` (the same turn, maybe other numbers). */
export function quatToEuler([x, y, z, w]) {
  const n = Math.hypot(x, y, z, w) || 1;
  [x, y, z, w] = [x / n, y / n, z / n, w / n];
  const m13 = Math.min(1, Math.max(-1, 2 * (x * z + y * w))), d = 180 / Math.PI;
  const ey = Math.asin(m13);
  if (Math.abs(m13) < 0.9999999) return [Math.atan2(-2 * (y * z - x * w), 1 - 2 * (x * x + y * y)) * d, ey * d, Math.atan2(-2 * (x * y - z * w), 1 - 2 * (y * y + z * z)) * d];
  return [Math.atan2(2 * (y * z + x * w), 1 - 2 * (x * x + z * z)) * d, ey * d, 0]; // gimbal lock: all the turn goes to x
}
/** Spherical interpolation between two unit quaternions, `u` 0..1, always the shorter way round (a and -a are the same turn). */
export function slerp(a, b, u) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const sign = d < 0 ? -1 : 1;
  d = Math.abs(d);
  let ka = 1 - u, kb = u;
  if (d < 0.9995) { const th = Math.acos(d), sn = Math.sin(th); ka = Math.sin((1 - u) * th) / sn; kb = Math.sin(u * th) / sn; } // nearly equal: a straight mix is exact enough
  const q = a.map((v, i) => ka * v + kb * sign * b[i]);
  const n = Math.hypot(...q) || 1;
  return q.map((v) => v / n);
}
/** Hamilton product a * b of two quaternions (b first, then a). */
export const quatMul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
/** The vector `v` turned by the quaternion `q`. */
export function quatRotate(q, v) {
  const t = quatMul(quatMul(q, [v[0], v[1], v[2], 0]), [-q[0], -q[1], -q[2], q[3]]);
  return [t[0], t[1], t[2]];
}

/**
 * The pose { p, r, s, q } of a part at time `t`, or null when it has no keys. Before the first key and after the last it
 * holds that key. Position and scale are mixed straight; rotation is a quaternion slerp (the shortest turn at an even
 * speed, no gimbal wobble), so `q` is the exact rotation and `r` (Euler degrees) is only the same turn for display.
 * A turn of more than 180 degrees between two keys needs a key in the middle.
 */
export function sampleKeys(keys, t) {
  if (!keys?.length) return null;
  const first = keys[0], last = keys[keys.length - 1];
  const pick = (k) => ({ p: [...k.p], r: [...k.r], s: [...k.s], q: eulerToQuat(k.r) });
  if (t <= first.t) return pick(first);
  if (t >= last.t) return pick(last);
  let i = 0;
  while (keys[i + 1].t <= t) i++;
  const a = keys[i], b = keys[i + 1];
  const u = easeAt(a.e, (t - a.t) / (b.t - a.t));
  const mix = (x, y) => x.map((v, j) => v + (y[j] - v) * u);
  const q = slerp(eulerToQuat(a.r), eulerToQuat(b.r), u);
  return { p: mix(a.p, b.p), r: quatToEuler(q), s: mix(a.s, b.s), q };
}

/**
 * Whether two poses ({ p, r, s }) are the same within `tol`: position and scale by value, rotation by the quaternion
 * (so 0 and 360 degrees are the same turn).
 */
export function samePose(a, b, tol = 1e-4) {
  if (!a || !b) return false;
  const close = (x, y) => x.every((v, i) => Math.abs(v - y[i]) <= tol);
  const qa = eulerToQuat(a.r), qb = eulerToQuat(b.r);
  const dot = Math.abs(qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3]);
  return close(a.p, b.p) && close(a.s, b.s) && 1 - dot <= tol;
}

/**
 * Auto-key (Blender's record button, Maya's auto key): the keys after a part's transform was changed while the timeline
 * sat on time `t`. The new pose becomes a key at `t` (an old key there keeps its easing). Nothing is added when the
 * pose did not really change: it equals `before` (the pose when the gesture began) or, with no `before`, what the clip
 * already gives at `t`. A part that had no keys yet and is changed away from time 0 also gets a key at 0 holding
 * `before`, so the clip starts from where the part stood instead of being a single held pose.
 * @param {object[]} keys the part's keys (cleaned)
 * @param {number} t the playhead, seconds
 * @param {{p:number[],r:number[],s:number[]}} pose the part's transform now (rotation in degrees)
 * @param {{p:number[],r:number[],s:number[]}} [before] the pose before the change
 * @returns the same list when nothing changed, else a new one
 */
export function autoKey(keys, t, pose, before) {
  const time = keyTime(t);
  const current = before ?? (keys.length ? sampleKeys(keys, time) : null);
  if (current && samePose(current, pose)) return keys;
  let next = keys;
  if (!keys.length && before && time > 0) next = setKey(next, 0, before, "ease");
  return setKey(next, time, pose, keys.length ? undefined : "ease");
}

/** Auto-key modes: "all" keys every channel, "changed" only the channels that moved. */
export const AUTO_KEY_MODES = ["all", "changed"];

/**
 * Whether auto-key should act now: it is switched on, and the timeline is neither playing nor being scrubbed
 * (a preview must never write keys).
 * @param {{on?:boolean, playing?:boolean, scrubbing?:boolean}} state
 */
export const shouldAutoKey = (state) => !!state?.on && !state.playing && !state.scrubbing;

/** The channels (of CHANNELS) whose value differs between two poses by more than `eps`. */
export function changedChannels(oldPose, newPose, eps = 1e-4) {
  return CHANNELS.filter((ch) => Math.abs(channelValue(newPose, ch) - channelValue(oldPose, ch)) > eps);
}

/**
 * Auto-key after an edit, by mode. "all": every channel of `newPose` is keyed at `t`. "changed": only the moved
 * channels are written; the others keep what the clip gives at `t` (or `oldPose` when there are no keys).
 * A key already at `t` is replaced and keeps its easing (through setKey).
 * @param {object[]} keys the part's keys (cleaned)
 * @param {number} t the playhead, seconds
 * @param {{p:number[],r:number[],s:number[]}} oldPose the pose before the edit
 * @param {{p:number[],r:number[],s:number[]}} newPose the pose after the edit
 * @param {"all"|"changed"} [mode]
 * @param {number} [eps] the smallest change that counts, per channel
 * @returns the same list when no channel changed, else a new one
 */
export function autoKeyChannels(keys, t, oldPose, newPose, mode = "changed", eps = 1e-4) {
  const moved = changedChannels(oldPose, newPose, eps);
  if (!moved.length) return keys;
  if (mode === "all") return setKey(keys, t, newPose);
  const base = (keys.length ? sampleKeys(keys, keyTime(t)) : oldPose) ?? oldPose;
  const pose = { p: [...base.p], r: [...base.r], s: [...base.s] };
  for (const ch of moved) pose[ch[0]][ "xyz".indexOf(ch[1])] = channelValue(newPose, ch);
  return setKey(keys, t, pose, keys.length ? undefined : "ease");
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
  const system = `You animate one 3D part with keyframes. A key is {"t": seconds 0-${LIMITS.duration[1]}, "p":[x,y,z] position, "r":[x,y,z] rotation in degrees (a turn between two keys takes the shorter way, so for a full spin use a key every 120 degrees at most), "s":[x,y,z] scale, "e": one of ${EASES.join("|")}}. `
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
