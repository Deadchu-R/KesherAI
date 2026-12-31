// The 3D editor's simplest rig as pure logic (no three.js, no DOM): a part can have a parent, and its children follow the
// parent's transform. A part's own keys (animation.js) are in its parent's space, as in Blender, Unreal and glTF, so
// moving or animating the parent carries the whole branch with it, and the GLB keeps the node tree.
// editor.js keeps the real links in three.js's own tree (object.parent); this file decides what is allowed (no loops),
// lists the choices for the "Parent" menu and works the world pose out for the tests and the chat.
import { cleanKey, eulerToQuat, quatMul, quatRotate, quatToEuler } from "./animation.js";

/** The most parts in one rig, so data from outside cannot freeze a phone. */
export const MAX_NODES = 5000;
const MAX_DEPTH = 64;

/**
 * Links from saved or model-made data (an object { child: parent } or a list of [child, parent]); a Map child id -> parent id.
 * Bad entries, links to itself and any link that would close a loop are dropped. Never throws.
 * @param {unknown} data
 */
export function cleanLinks(data) {
  const pairs = Array.isArray(data) ? data : data && typeof data === "object" ? Object.entries(data) : [];
  let links = new Map();
  for (const pair of pairs.slice(0, MAX_NODES)) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const [child, parent] = pair;
    if (typeof child !== "string" || typeof parent !== "string" || !child || !parent) continue;
    links = setParent(links, child, parent);
  }
  return links;
}

/** The parent's id of `id`, or null for a top-level part. */
export const parentOf = (links, id) => links.get(id) ?? null;
/** The ids directly under `id`, in the order they were linked. */
export const childrenOf = (links, id) => [...links].filter(([, p]) => p === id).map(([c]) => c);
/** Every id below `id` (children, their children, ...), nearest first. */
export function descendantsOf(links, id) {
  const out = [];
  for (let row = [id]; row.length && out.length < MAX_NODES;) {
    row = row.flatMap((x) => childrenOf(links, x));
    out.push(...row);
  }
  return out;
}
/** The ids above `id`: its parent first, the top of the branch last (stops at a loop, which cannot be made here). */
export function ancestorsOf(links, id) {
  const out = [];
  for (let p = parentOf(links, id); p && out.length < MAX_DEPTH && !out.includes(p); p = parentOf(links, p)) out.push(p);
  return out;
}
/** How many parents `id` has above it (0 for a top-level part): the indent in the part list. */
export const depthOf = (links, id) => ancestorsOf(links, id).length;

/** True when `child` may get `parent` (null = top level): not itself and not one of its own descendants (that would be a loop). */
export function canParent(links, child, parent) {
  if (!child) return false;
  if (parent === null || parent === undefined) return true;
  return parent !== child && !ancestorsOf(links, parent).includes(child);
}
/** The ids from `ids` that `child` may choose as its parent: the "Parent" menu's list. */
export const parentOptions = (links, ids, child) => ids.filter((id) => id !== child && canParent(links, child, id));

/**
 * Where a part dropped on a list row goes (the outliner's drag, Blender's and Unity's): the middle of the row puts it
 * under that row ("into"), the top or bottom edge puts it beside that row, under the row's own parent ("beside").
 * Returns the new parent's id, null for top level, or undefined when the drop is not allowed (onto itself, onto its own
 * descendant, or nothing changes), so the caller never has to check twice.
 *
 * @param links - The parent links.  @param child - The dragged part's id.  @param over - The row's id (null = the empty list below the rows).
 * @param zone - "into" or "beside".
 */
export function dropParent(links, child, over, zone) {
  if (!child || over === child) return undefined;
  const to = over === null || over === undefined ? null : zone === "into" ? over : parentOf(links, over);
  return canParent(links, child, to) && parentOf(links, child) !== to ? to : undefined;
}
/** Which part of a row the pointer is over: the middle half is "into", the top and bottom quarters "beside". `ratio` is 0 (top) to 1 (bottom). */
export const dropZone = (ratio) => (ratio > 0.25 && ratio < 0.75 ? "into" : "beside");

/** New links with `child` under `parent` (null = top level); the same links when that is not allowed or changes nothing. */
export function setParent(links, child, parent) {
  const to = parent ?? null;
  if (!canParent(links, child, to) || parentOf(links, child) === to) return links;
  const next = new Map(links);
  if (to === null) next.delete(child); else next.set(child, to);
  return next.size > MAX_NODES ? links : next;
}
/** New links without part `id`: its children move up to its own parent (nothing is left hanging in the air). */
export function removeNode(links, id) {
  const up = parentOf(links, id), next = new Map();
  for (const [c, p] of links) {
    if (c === id) continue;
    if (p === id) { if (up) next.set(c, up); } else next.set(c, p);
  }
  return next;
}
/** `ids` with every parent before its children (the order to pose them in); the rest keeps its order. */
export function parentsFirst(links, ids) {
  return [...ids].map((id, i) => ({ id, i, d: depthOf(links, id) })).sort((a, b) => a.d - b.d || a.i - b.i).map((x) => x.id);
}

/**
 * The world pose { p, q, s } of `id`: its own pose (`poses`: Map id -> { p, q, s }, q = [x, y, z, w]) put on top of its
 * parents', root first. Exact when every parent scales evenly (the same on x, y and z); with an uneven parent scale a turned
 * child would also shear, which a position/rotation/scale triple cannot hold, so three.js's own matrices are the truth there.
 * A part with no pose counts as standing still (no move, no turn, scale 1).
 */
export function worldPose(links, poses, id) {
  const rest = { p: [0, 0, 0], q: [0, 0, 0, 1], s: [1, 1, 1] };
  let world = null;
  for (const x of [...ancestorsOf(links, id)].reverse().concat(id)) {
    const l = poses.get(x) ?? rest;
    if (!world) { world = { p: [...l.p], q: [...l.q], s: [...l.s] }; continue; }
    const turned = quatRotate(world.q, l.p.map((v, i) => v * world.s[i]));
    world = { p: world.p.map((v, i) => v + turned[i]), q: quatMul(world.q, l.q), s: world.s.map((v, i) => v * l.s[i]) };
  }
  return world ?? rest;
}

/**
 * A normal `n` of part `id` moved by its world pose: the inverse transpose of the pose's scale and turn
 * (`R * (n / s)`), then normalised, so a stretched part's normals stay unit length and point the right way.
 * A zero scale on an axis drops that axis instead of dividing by zero (never NaN); a normal that ends up
 * zero (all scales zero, or a zero input) stays zero. Exact when every parent scales evenly; with an
 * uneven parent scale the turn is the same one `worldPose` gives (the shear a triple cannot hold is dropped).
 * @param {Map<string, string>} links - The parent links.  @param {Map<string, { p: number[], q: number[], s: number[] }>} poses - The parts' own poses.
 * @param {string} id - The part.  @param {number[]} n - The normal at rest.
 * @returns {number[]} The posed normal, unit length (or zero when the pose collapses it).
 */
export function poseNormal(links, poses, id, n) {
  const w = worldPose(links, poses, id);
  const inv = w.s.map((v) => (v === 0 ? 0 : 1 / v));
  const out = quatRotate(w.q, [n[0] * inv[0], n[1] * inv[1], n[2] * inv[2]]);
  const len = Math.hypot(out[0], out[1], out[2]);
  return len > 0 ? out.map((v) => v / len) : [0, 0, 0];
}

/** A pose put on top of a parent's: `a` (the parent's world pose) then `b` (the child's own), the same sums as `worldPose`. */
function compose(a, b) {
  const turned = quatRotate(a.q, b.p.map((x, j) => x * a.s[j]));
  return { p: a.p.map((v, i) => v + turned[i]), q: quatMul(a.q, b.q), s: a.s.map((v, i) => v * b.s[i]) };
}
/** The pose that undoes `a` (exact for an even scale). */
function invert(a) {
  const q = [-a.q[0], -a.q[1], -a.q[2], a.q[3]], s = a.s.map((v) => 1 / (v || 1)), t = quatRotate(q, a.p);
  return { p: t.map((v, i) => -v * s[i]), q, s };
}

/**
 * A part's keys (each a pose in its parent's space) put in the space of a new parent so the animation looks the same:
 * every key becomes `inverse(new parent) * old parent * key`, with both parents at rest. Exact when the parents scale
 * evenly; with an uneven scale a turned child would also shear, which a key cannot hold, so it is the nearest pose.
 *
 * @param keys - The part's keys ({ t, p, r (Euler degrees), s, e }).
 * @param oldParent - The old parent's world pose `{ p, q, s }` (the model's root = no move, no turn, scale 1).
 * @param newParent - The new parent's world pose.
 * @returns New keys (the originals are not changed).
 */
export function reexpressKeys(keys, oldParent, newParent) {
  const into = invert(newParent);
  return keys.map((k) => {
    const w = compose(oldParent, { p: k.p, q: eulerToQuat(k.r), s: k.s });
    const l = compose(into, w);
    return cleanKey({ t: k.t, p: l.p, r: quatToEuler(l.q), s: l.s, e: k.e }) ?? k;
  });
}
