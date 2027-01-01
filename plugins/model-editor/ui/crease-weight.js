// Partial creases for subdivision (Blender's Edge Crease with a weight between 0 and 1), as pure logic (no three.js,
// no DOM): a crease of 1 keeps an edge fully sharp, 0 leaves it smooth, and anything between blends the two.
// This is a library only: nothing here is wired into the editor or into subdivide.js, which still uses full creases.
// The tests (packages/core/src/model-crease-weight.test.ts) run this same file.
//
// Weights live in a Map keyed by the edge name "a|b" (the smaller corner first, as bevel.js names a tapped edge).
// A weight of 0 means "no crease", so such edges are not stored at all.

/**
 * Clamps a crease weight to the range 0 to 1.
 *
 * @param weight - The weight to clamp; a non-finite number counts as 0 (no crease).
 * @returns The weight, between 0 and 1.
 */
export function clampCreaseWeight(weight) {
  const w = Number(weight);
  if (!Number.isFinite(w)) return 0;
  return Math.min(1, Math.max(0, w));
}

/**
 * The name of the edge between corners `a` and `b`: "a|b" with the smaller corner first, so the same edge always
 * has the same name whichever way it is named.
 *
 * @param a - One corner of the edge.
 * @param b - The other corner of the edge.
 * @returns The edge name, e.g. "1|3".
 */
export function edgeKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * Reads an edge name "a|b" back into its two corners, smaller first.
 *
 * @param key - The edge name to read.
 * @returns [a, b] with a < b, or null when the name is not two different corner numbers.
 */
export function parseEdgeKey(key) {
  const m = /^(\d+)\|(\d+)$/.exec(key);
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[2]);
  if (a === b) return null;
  return a < b ? [a, b] : [b, a];
}

/**
 * Stores a crease weight for the edge between corners `a` and `b` in a new Map (the given Map is not changed).
 * The weight is clamped to 0 to 1; a weight of 0 removes the edge, so "no crease" is never stored.
 *
 * @param weights - The current weights, keyed by edge name.
 * @param a - One corner of the edge.
 * @param b - The other corner of the edge.
 * @param weight - The crease weight, 0 (smooth) to 1 (fully sharp).
 * @returns A new Map with the weight stored (or the edge removed when the weight is 0).
 */
export function setCreaseWeight(weights, a, b, weight) {
  const out = new Map(weights);
  const w = clampCreaseWeight(weight);
  if (a === b || w <= 0) out.delete(edgeKey(a, b));
  else out.set(edgeKey(a, b), w);
  return out;
}

/**
 * The crease weight of the edge between corners `a` and `b`, or 0 when the edge has no crease.
 *
 * @param weights - The weights, keyed by edge name.
 * @param a - One corner of the edge.
 * @param b - The other corner of the edge.
 * @returns The weight, between 0 and 1.
 */
export function getCreaseWeight(weights, a, b) {
  return weights.get(edgeKey(a, b)) ?? 0;
}

/**
 * Builds a weights Map from [a, b, weight] triples (the corners of an edge and its weight). The weight is
 * clamped, a weight of 0 stores nothing, and when an edge appears twice the last weight wins.
 *
 * @param entries - Triples of [corner a, corner b, weight].
 * @returns A new Map keyed by edge name.
 */
export function creaseWeightsFromEntries(entries) {
  let out = new Map();
  for (const [a, b, weight] of entries ?? []) out = setCreaseWeight(out, a, b, weight);
  return out;
}

/**
 * The weight a crease keeps after one subdivision level: it halves each level, so a full crease (1) becomes
 * 0.5, then 0.25, and fades out over a few levels instead of staying sharp forever. This is the documented
 * decay rule for the child edges; a weight of 0 stays 0.
 *
 * @param weight - The parent edge's weight before subdivision.
 * @returns The child edges' weight, between 0 and 1.
 */
export function childCreaseWeight(weight) {
  return clampCreaseWeight(weight) * 0.5;
}

/**
 * The weights of the two halves of each creased edge after one subdivision level. `halves` lists, for each
 * creased edge, its two corners and the new corner placed on it: [a, mid, b]. Each half gets
 * `childCreaseWeight` of its parent's weight; halves of edges with no crease are skipped.
 *
 * @param weights - The weights before subdivision, keyed by edge name.
 * @param halves - [a, mid, b] triples: the parent edge's corners and the new corner on it.
 * @returns A new Map with the child edges' weights, keyed by edge name.
 */
export function splitCreaseWeights(weights, halves) {
  const out = new Map();
  for (const [a, mid, b] of halves ?? []) {
    const w = getCreaseWeight(weights, a, b);
    if (w <= 0) continue;
    const child = childCreaseWeight(w);
    out.set(edgeKey(a, mid), child);
    out.set(edgeKey(mid, b), child);
  }
  return out;
}

/**
 * Blends a corner's position between the smooth subdivision result and the sharp (crease) result by a weight:
 * 0 gives the smooth position, 1 the sharp one, and anything between is the straight line between them.
 * Neither input is changed.
 *
 * @param smooth - The corner's position from smooth subdivision, [x, y, z].
 * @param sharp - The corner's position when the crease is full, [x, y, z].
 * @param weight - The crease weight, 0 (smooth) to 1 (sharp); clamped to 0 to 1.
 * @returns A new [x, y, z] position.
 * @throws RangeError when either position does not have exactly three numbers.
 */
export function blendCreasePosition(smooth, sharp, weight) {
  if (smooth?.length !== 3 || sharp?.length !== 3) throw new RangeError("A position is [x, y, z]");
  const w = clampCreaseWeight(weight);
  return [0, 1, 2].map((i) => (1 - w) * smooth[i] + w * sharp[i]);
}
