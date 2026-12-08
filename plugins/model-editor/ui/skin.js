// The 3D editor's bones and skinning basics as pure logic (no three.js, no DOM). A bone is a segment from `head` to
// `tail` with an envelope: every point within `radius` of the segment is fully the bone's, and the pull fades out over
// the next `falloff` radii (Blender's "envelope" weights, glTF's JOINTS_0 / WEIGHTS_0 layout). `skinWeights` turns bones
// and a mesh's vertex positions into at most four influences per vertex, weights adding up to 1; `poseVertex` moves a
// vertex by the bones' poses (linear blend skinning), for the tests and the chat. editor.js only holds the bones and
// calls these; nothing here throws on bad data.
import { quatRotate } from "./animation.js";

/** The most bones in one rig, and the most that pull on one vertex (glTF's four). */
export const MAX_BONES = 128;
export const MAX_INFLUENCES = 4;

const num = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const vec = (v) => (Array.isArray(v) && v.length >= 3 ? [num(v[0], 0), num(v[1], 0), num(v[2], 0)] : null);

/**
 * Bones from saved or model-made data: a list of { id, head, tail, radius?, falloff? }. Entries without an id or two
 * points, repeated ids and anything past MAX_BONES are dropped; `radius` is at least 1e-4 (default 0.1) and `falloff`
 * (how many radii the pull fades over) between 0.1 and 10 (default 1). Never throws.
 * @param {unknown} data
 * @returns {{ id: string, head: number[], tail: number[], radius: number, falloff: number }[]}
 */
export function cleanBones(data) {
  const seen = new Set(), out = [];
  for (const b of Array.isArray(data) ? data.slice(0, MAX_BONES * 4) : []) {
    const head = vec(b?.head), tail = vec(b?.tail);
    if (typeof b?.id !== "string" || !b.id || seen.has(b.id) || !head || !tail) continue;
    seen.add(b.id);
    out.push({ id: b.id, head, tail, radius: Math.max(1e-4, num(b.radius, 0.1)), falloff: Math.min(10, Math.max(0.1, num(b.falloff, 1))) });
    if (out.length >= MAX_BONES) break;
  }
  return out;
}

/** The distance from point `p` to the segment a-b (a zero-length bone is a point). */
export function distToSegment(p, a, b) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
  const t = len2 > 0 ? Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / len2)) : 0;
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
}

/**
 * How strongly one bone pulls on point `p`, 0 to 1: 1 inside the radius, then a smooth fade to 0 at radius * (1 + falloff).
 * @param {{ head: number[], tail: number[], radius: number, falloff: number }} bone
 * @param {number[]} p
 */
export function envelopeWeight(bone, p) {
  const d = distToSegment(p, bone.head, bone.tail);
  if (d <= bone.radius) return 1;
  const reach = bone.radius * bone.falloff;
  if (d >= bone.radius + reach) return 0;
  const x = 1 - (d - bone.radius) / reach;
  return x * x * (3 - 2 * x); // smoothstep: no kink where the fade starts or ends
}

/**
 * The skin of a mesh: for every vertex the (up to four) strongest bones and their weights, normalised to add up to 1.
 * A vertex no envelope reaches is given to its nearest bone completely, so no vertex stays unskinned (a stray point
 * never stays behind when the rest moves). Output is in glTF's layout: `joints` (Uint16, 4 per vertex, index into
 * `bones`; unused slots 0 with weight 0) and `weights` (Float32, 4 per vertex).
 *
 * @param {ReturnType<typeof cleanBones>} bones  @param {ArrayLike<number>} positions - x, y, z per vertex.
 * @returns {{ joints: Uint16Array, weights: Float32Array, vertices: number, fallback: number }}
 *   `fallback` = how many vertices were out of every envelope and went to the nearest bone.
 */
export function skinWeights(bones, positions) {
  const n = Math.floor((positions?.length ?? 0) / 3);
  const joints = new Uint16Array(n * MAX_INFLUENCES), weights = new Float32Array(n * MAX_INFLUENCES);
  let fallback = 0;
  if (!bones.length) return { joints, weights, vertices: n, fallback: n };
  const p = [0, 0, 0];
  for (let v = 0; v < n; v++) {
    p[0] = positions[v * 3]; p[1] = positions[v * 3 + 1]; p[2] = positions[v * 3 + 2];
    const pulls = [];
    for (let b = 0; b < bones.length; b++) { const w = envelopeWeight(bones[b], p); if (w > 0) pulls.push([b, w]); }
    if (!pulls.length) {
      let best = 0, bestD = Infinity;
      bones.forEach((bone, b) => { const d = distToSegment(p, bone.head, bone.tail) - bone.radius; if (d < bestD) { bestD = d; best = b; } });
      pulls.push([best, 1]);
      fallback++;
    }
    pulls.sort((x, y) => y[1] - x[1] || x[0] - y[0]);
    const top = pulls.slice(0, MAX_INFLUENCES), sum = top.reduce((s, [, w]) => s + w, 0);
    top.forEach(([b, w], k) => { joints[v * 4 + k] = b; weights[v * 4 + k] = w / sum; });
  }
  return { joints, weights, vertices: n, fallback };
}

/**
 * One vertex moved by the bones' poses (linear blend skinning). `poses[i]` is bone i's change from rest as
 * { q: [x, y, z, w], t: [x, y, z] } (a turn about the bone's head, then a move); a missing pose is rest.
 *
 * @param {number[]} p - The vertex at rest.  @param {number[]} joints4 - Its four bone indices.  @param {number[]} weights4 - Their weights.
 * @param {{ head: number[] }[]} bones  @param {({ q?: number[], t?: number[] } | undefined)[]} poses
 */
export function poseVertex(p, joints4, weights4, bones, poses) {
  const out = [0, 0, 0];
  for (let k = 0; k < MAX_INFLUENCES; k++) {
    const w = weights4[k];
    if (!(w > 0)) continue;
    const bone = bones[joints4[k]], pose = poses[joints4[k]];
    let x = p;
    if (bone && pose) {
      const h = bone.head, t = pose.t ?? [0, 0, 0];
      const r = pose.q ? quatRotate(pose.q, [p[0] - h[0], p[1] - h[1], p[2] - h[2]]) : [p[0] - h[0], p[1] - h[1], p[2] - h[2]];
      x = [h[0] + r[0] + t[0], h[1] + r[1] + t[1], h[2] + r[2] + t[2]];
    }
    out[0] += w * x[0]; out[1] += w * x[1]; out[2] += w * x[2];
  }
  return out;
}

/** A short line about a skin, for the panel and the chat: vertices, bones used and how many fell back to the nearest bone. */
export function skinSummary(skin, boneCount) {
  const used = new Set();
  for (let i = 0; i < skin.weights.length; i++) if (skin.weights[i] > 0) used.add(skin.joints[i]);
  return { vertices: skin.vertices, bonesUsed: used.size, bones: boneCount, fallback: skin.fallback };
}
