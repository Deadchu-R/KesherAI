// The 3D editor's seams as they are saved in a GLB and tapped on a part, as pure functions (no page, no clock):
// a part's seams travel in its node's glTF `extras` under `kesherSeams`, so they come back when the file is opened again
// (in this editor or in the chat's model_unwrap tool) and ride along into game projects. packages/core/src/model-seams.ts
// holds the copy the chat tool uses (a test keeps them the same). Edges are named by `seamKey` of uv-unwrap.js.

import { nearestCorner, seamPath } from "./uv-unwrap.js";

/** The glTF extras name the seams are saved under. */
export const SEAMS_EXTRA = "kesherSeams";
/** Most seams one part may carry (a hostile file cannot make the page build a huge list). */
export const MAX_SEAMS = 200000;

const name = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * The seams of a part in the small form that is written in the file: `{ v, n, idx, e }` with `e` the corner pairs, flat.
 * `n` and `idx` (corner and index counts) tie the seams to the geometry they were made on, so an edit that changes the
 * corners drops them instead of cutting the wrong edges.
 *
 * @param {Iterable<string>} keys  Edge names such as "3|7".
 * @param {number} n  The part's corner count.
 * @param {number} idx  The part's index count (0 when it has no index).
 * @returns {{v: 1, n: number, idx: number, e: number[]} | undefined} Nothing when there are no seams.
 */
export function packSeams(keys, n, idx) {
  const pairs = [];
  for (const k of keys) {
    const m = /^(\d+)\|(\d+)$/.exec(k);
    const a = m ? Math.min(Number(m[1]), Number(m[2])) : -1, b = m ? Math.max(Number(m[1]), Number(m[2])) : -1;
    if (m && b < n && a !== b) pairs.push([a, b]);
  }
  if (!pairs.length) return undefined;
  pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  return { v: 1, n, idx, e: pairs.slice(0, MAX_SEAMS).flat() };
}

/**
 * The seams from what a file holds, checked: only whole numbers inside the part's corners, at most `MAX_SEAMS`, and only
 * when the saved corner and index counts equal the part's now.
 *
 * @param {unknown} raw  The extras value (anything).
 * @param {number} n  The part's corner count now.
 * @param {number} idx  Its index count now.
 * @returns {string[]} Edge names; empty when the file's seams are not for this geometry or are not valid.
 */
export function unpackSeams(raw, n, idx) {
  if (!raw || typeof raw !== "object" || raw.v !== 1 || raw.n !== n || raw.idx !== idx || !Array.isArray(raw.e) || raw.e.length % 2 || raw.e.length > MAX_SEAMS * 2) return [];
  const out = new Set();
  for (let i = 0; i < raw.e.length; i += 2) {
    const a = raw.e[i], b = raw.e[i + 1];
    if (Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b >= 0 && a < n && b < n && a !== b) out.add(name(a, b));
  }
  return [...out];
}

/**
 * One tap of the two-tap seam path (Blender's "Mark Seam from path"): the first tap picks the start corner, the second the
 * end, and the seam is the shortest way along the part's edges between them.
 *
 * @param {{positions: ArrayLike<number>, index?: ArrayLike<number> | null}} mesh  The part as uv-unwrap.js reads it.
 * @param {number | null} first  The start corner picked by the first tap, or null before it.
 * @param {number[]} point  The tapped point in the part's own space.
 * @returns {{ first: number } | { keys: string[] } | { error: string }} The start after the first tap; the edge names after
 *   the second; or `error` ("same": both taps on one corner, "none": no edge path joins them).
 */
export function tapSeamPath(mesh, first, point) {
  const c = nearestCorner(mesh, point);
  if (c < 0) return { error: "none" };
  if (first === null || first === undefined) return { first: c };
  if (c === first) return { error: "same" };
  const keys = seamPath(mesh, first, c);
  return keys?.length ? { keys } : { error: "none" };
}
