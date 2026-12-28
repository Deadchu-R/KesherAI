// The 3D editor's bones and skinning basics as pure logic (no three.js, no DOM). A bone is a segment from `head` to
// `tail` with an envelope: every point within `radius` of the segment is fully the bone's, and the pull fades out over
// the next `falloff` radii (Blender's "envelope" weights, glTF's JOINTS_0 / WEIGHTS_0 layout). `skinWeights` turns bones
// and a mesh's vertex positions into at most four influences per vertex, weights adding up to 1; `poseVertex` moves a
// vertex by the bones' poses (linear blend skinning), for the tests and the chat. editor.js only holds the bones and
// calls these; nothing here throws on bad data. `addSkinToGlb` is the export side: it takes the GLB the exporter wrote
// (meshes already carry JOINTS_0 / WEIGHTS_0) and adds the joint nodes, a skin per skinned mesh (joints, inverse bind
// matrices, skeleton) as plain bytes, so it is tested without three.js by writing a GLB and reading it back.
import { quatMul, quatRotate, restoreKeys, sampleKeys } from "./animation.js";

/** The most bones in one rig, and the most that pull on one vertex (glTF's four). */
export const MAX_BONES = 128;
export const MAX_INFLUENCES = 4;

const num = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const vec = (v) => (Array.isArray(v) && v.length >= 3 ? [num(v[0], 0), num(v[1], 0), num(v[2], 0)] : null);

/**
 * Bones from saved or model-made data: a list of { id, head, tail, radius?, falloff? }. Entries without an id (cut to 60 characters) or two
 * points, repeated ids and anything past MAX_BONES are dropped; `radius` is at least 1e-4 (default 0.1) and `falloff`
 * (how many radii the pull fades over) between 0.1 and 10 (default 1). Never throws.
 * @param {unknown} data
 * A bone's `parent` (another bone's id) makes a hierarchy; a parent that does not exist, the bone itself, or one that
 * would close a loop is dropped.
 * A bone's `anim` (its keys on the timeline: `p` is a move, `r` a turn in degrees about the head, `s` is not used) is kept as
 * animation.js cleans it, and left out when it has none.
 * @returns {{ id: string, head: number[], tail: number[], radius: number, falloff: number, parent?: string, anim?: object[] }[]}
 */
export function cleanBones(data) {
  const seen = new Set(), out = [];
  for (const b of Array.isArray(data) ? data.slice(0, MAX_BONES * 4) : []) {
    const head = vec(b?.head), tail = vec(b?.tail), id = typeof b?.id === "string" ? b.id.slice(0, 60) : "";
    if (!id || seen.has(id) || !head || !tail) continue;
    seen.add(id);
    const anim = restoreKeys(b.anim), parent = typeof b.parent === "string" ? b.parent.slice(0, 60) : "";
    out.push({ id, head, tail, ...(parent ? { parent } : {}), radius: Math.max(1e-4, num(b.radius, 0.1)), falloff: Math.min(10, Math.max(0.1, num(b.falloff, 1))), ...(anim.length ? { anim } : {}) });
    if (out.length >= MAX_BONES) break;
  }
  // Parents must exist, and no chain may loop back on itself.
  const byId = new Map(out.map((b) => [b.id, b]));
  for (const b of out) {
    if (b.parent && (b.parent === b.id || !byId.has(b.parent))) delete b.parent;
  }
  for (const b of out) {
    const chain = new Set([b.id]);
    for (let p = b.parent; p; p = byId.get(p)?.parent) {
      if (chain.has(p)) { delete b.parent; break; }
      chain.add(p);
    }
  }
  return out;
}

/** The indices of bone `i` and everything below it in the hierarchy (its children, theirs, and so on). */
export function boneBranch(bones, i) {
  const ids = new Set([bones[i]?.id]), out = [];
  for (let again = true; again;) {
    again = false;
    bones.forEach((b, k) => { if (!out.includes(k) && (k === i || (b.parent && ids.has(b.parent)))) { out.push(k); ids.add(b.id); again = true; } });
  }
  return out.sort((a, b) => a - b);
}

/**
 * Gives bone `i` a new parent (an id, or "" for none) and returns the new list, or null when that is not allowed: the parent
 * is the bone itself or one below it (it would loop). The bones keep their places; only the link changes.
 */
export function setBoneParent(bones, i, parentId) {
  const bone = bones[i];
  if (!bone || (parentId && (!bones.some((b) => b.id === parentId) || boneBranch(bones, i).some((k) => bones[k].id === parentId)))) return null;
  return bones.map((b, k) => { if (k !== i) return b; const { parent: _old, ...rest } = b; return parentId ? { ...rest, parent: parentId } : rest; });
}

/**
 * Bone `i` taken out of the hierarchy's links when it is deleted: its children go up to its parent (or become roots).
 * Returns the list without the bone.
 */
export function removeBoneKeepChildren(bones, i) {
  const gone = bones[i];
  return bones.filter((_, k) => k !== i).map((b) => {
    if (b.parent !== gone?.id) return b;
    const { parent: _old, ...rest } = b;
    return gone.parent ? { ...rest, parent: gone.parent } : rest;
  });
}

/**
 * The other side's name for a bone: ".L" / ".R", "_L" / "_R", " Left" / " Right" (and the Hebrew שמאל / ימין) are swapped,
 * keeping the case; a name with no side gets ".mirror" added.
 * @param {string} id
 * @returns {string}
 */
export function mirrorName(id) {
  const swap = (side) => ({ l: "r", r: "l", left: "right", right: "left", "שמאל": "ימין", "ימין": "שמאל" })[side.toLowerCase()];
  const re = /(^|[._\- ])(l|r|left|right|שמאל|ימין)(?=$|[._\- ])/i;
  const m = re.exec(id);
  if (!m) return `${id}.mirror`.slice(0, 60);
  const to = swap(m[2]), asked = m[2];
  const out = asked === asked.toUpperCase() && asked !== asked.toLowerCase() ? to.toUpperCase() : asked[0] === asked[0].toUpperCase() && asked !== asked.toLowerCase() ? to[0].toUpperCase() + to.slice(1) : to;
  return (id.slice(0, m.index) + m[1] + out + id.slice(m.index + m[0].length)).slice(0, 60);
}

/**
 * Blender's Symmetrize for bones: a mirrored copy of the bones across the plane `axis` = `center` (axis 0 = x, 1 = y, 2 = z),
 * named by {@link mirrorName}. A bone lying on the plane (both ends within 1e-4 of it), one whose mirrored name already
 * exists, and a bone that is itself a mirrored copy of another are left out. A copy's parent is the parent's own copy when
 * that was made, else the same parent (a bone on the plane, such as the spine). A bone's keys on the timeline are
 * copied mirrored too: the move along `axis` and the turns about the other two axes change sign.
 * Never throws; the result goes through {@link cleanBones} so the limit of MAX_BONES holds.
 * @param {ReturnType<typeof cleanBones>} bones  @param {0 | 1 | 2} [axis]  @param {number} [center]
 * @returns {{ bones: ReturnType<typeof cleanBones>, added: number }}
 */
export function mirrorBones(bones, axis = 0, center = 0) {
  const list = cleanBones(bones), k = axis === 1 ? 1 : axis === 2 ? 2 : 0, c = num(center, 0), names = new Set(list.map((b) => b.id));
  const flip = (p) => p.map((v, i) => (i === k ? 2 * c - v : v));
  const copies = [], made = new Map();
  const mirrorKey = (key) => ({ ...key, p: key.p.map((v, i) => (i === k ? -v : v) || 0), r: key.r.map((v, i) => (i === k ? v : -v) || 0) });
  for (const b of list) {
    if (Math.abs(b.head[k] - c) < 1e-4 && Math.abs(b.tail[k] - c) < 1e-4) continue;
    const id = mirrorName(b.id);
    // Already mirrored: its twin exists, or it is itself the ".mirror" copy of a bone that is there.
    if (names.has(id) || (b.id.endsWith(".mirror") && names.has(b.id.slice(0, -7)))) continue;
    made.set(b.id, id);
    copies.push({ id, head: flip(b.head), tail: flip(b.tail), radius: b.radius, falloff: b.falloff, ...(b.parent ? { parent: b.parent } : {}), ...(b.anim ? { anim: b.anim.map(mirrorKey) } : {}) });
  }
  copies.forEach((n) => { if (n.parent && made.has(n.parent)) n.parent = made.get(n.parent); });
  const out = cleanBones([...list, ...copies]);
  return { bones: out, added: out.length - list.length };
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
 * Every bone's whole change from rest, composed down the hierarchy: a bone's own pose (a turn about its head, then a move)
 * first, then its parent's whole change, and so on up. Returns `{ q, t }` per bone: a point `x` goes to quatRotate(q, x) + t.
 * With no parents this is each bone's own pose (a bone with no pose is rest).
 * @param {{ id: string, head: number[], parent?: string }[]} bones  @param {({ q?: number[], t?: number[] } | undefined)[]} poses
 * @returns {{ q: number[], t: number[] }[]}
 */
export function worldPoses(bones, poses) {
  const index = new Map(bones.map((b, i) => [b.id, i])), done = [];
  const walk = (i, depth) => {
    if (done[i]) return done[i];
    const bone = bones[i], pose = poses[i], h = bone.head;
    const q = pose?.q ?? [0, 0, 0, 1], t = pose?.t ?? [0, 0, 0], rh = quatRotate(q, h);
    const sc = isScaled(pose?.s) ? pose.s.map((v) => (Number.isFinite(v) ? v : 1)) : null;
    const up = bone.parent !== undefined && depth < bones.length ? index.get(bone.parent) : undefined;
    const p = up !== undefined ? walk(up, depth + 1) : null;
    if (!sc && !p?.m) {
      let total = { q, t: [h[0] - rh[0] + t[0], h[1] - rh[1] + t[1], h[2] - rh[2] + t[2]] };
      if (p) {
        const moved = quatRotate(p.q, total.t);
        total = { q: quatMul(p.q, q), t: [moved[0] + p.t[0], moved[1] + p.t[1], moved[2] + p.t[2]] };
      }
      return (done[i] = total);
    }
    // A scale somewhere in the chain: carry the whole 3x3 matrix (scale first, then the turn, both about the head).
    const r = quatMat(q), own = sc ? [r[0] * sc[0], r[1] * sc[1], r[2] * sc[2], r[3] * sc[0], r[4] * sc[1], r[5] * sc[2], r[6] * sc[0], r[7] * sc[1], r[8] * sc[2]] : r;
    const lh = matVec(own, h), ownT = [h[0] - lh[0] + t[0], h[1] - lh[1] + t[1], h[2] - lh[2] + t[2]];
    if (!p) return (done[i] = { q, t: ownT, m: own });
    const pm = p.m ?? quatMat(p.q), moved = matVec(pm, ownT);
    return (done[i] = { q: quatMul(p.q, q), t: [moved[0] + p.t[0], moved[1] + p.t[1], moved[2] + p.t[2]], m: matMul(pm, own) });
  };
  return bones.map((_, i) => walk(i, 0));
}

/** The matrix that carries normals for a whole change: the inverse transpose of `m` (for a turn alone, the turn itself). */
function normalMatrix(w) {
  if (!w.m) return quatMat(w.q);
  const [a, b, c, d, e, f, g, h, i] = w.m;
  const cof = [e * i - f * h, f * g - d * i, d * h - e * g, c * h - b * i, a * i - c * g, b * g - a * h, b * f - c * e, c * d - a * f, a * e - b * d];
  const det = a * cof[0] + b * cof[1] + c * cof[2];
  return Math.abs(det) < 1e-12 ? w.m : cof.map((v) => v / det);
}

/**
 * One normal moved by the bones' poses: each bone's inverse-transpose matrix (so a stretched bone does not tilt it the wrong
 * way) blended by the weights, then made length 1 again. Without any scale it turns exactly as the points do.
 * @param {number[]} n - The normal at rest.  @param {number[]} joints4  @param {number[]} weights4
 * @param {{ q: number[], t: number[], m?: number[] }[]} whole - From worldPoses.
 */
export function poseNormal(n, joints4, weights4, whole) {
  const out = [0, 0, 0];
  for (let k = 0; k < MAX_INFLUENCES; k++) {
    const w = weights4[k];
    if (!(w > 0)) continue;
    const m = whole[joints4[k]];
    const x = m ? matVec(normalMatrix(m), n) : n;
    out[0] += w * x[0]; out[1] += w * x[1]; out[2] += w * x[2];
  }
  const len = Math.hypot(out[0], out[1], out[2]);
  return len > 1e-12 ? [out[0] / len, out[1] / len, out[2] / len] : [n[0], n[1], n[2]];
}

/**
 * A whole mesh's normals posed by the bones (see poseNormal). Same `joints` / `weights` as poseSkin. Returns the new
 * normals (3 per vertex); the input is not touched.
 * @param {ArrayLike<number>} rest  @param {ArrayLike<number>} joints  @param {ArrayLike<number>} weights
 * @param {Parameters<typeof poseVertex>[3]} bones  @param {Parameters<typeof poseVertex>[4]} poses
 */
export function poseNormals(rest, joints, weights, bones, poses) {
  const n = Math.floor(rest.length / 3), out = new Float32Array(n * 3), whole = worldPoses(bones, poses);
  for (let v = 0; v < n; v++) {
    const at = poseNormal([rest[v * 3], rest[v * 3 + 1], rest[v * 3 + 2]], [joints[v * 4], joints[v * 4 + 1], joints[v * 4 + 2], joints[v * 4 + 3]], [weights[v * 4], weights[v * 4 + 1], weights[v * 4 + 2], weights[v * 4 + 3]], whole);
    out[v * 3] = at[0]; out[v * 3 + 1] = at[1]; out[v * 3 + 2] = at[2];
  }
  return out;
}

/** Row-major 3x3 matrix of a unit quaternion [x, y, z, w]. */
function quatMat([x, y, z, w]) {
  return [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
}
function matMul(a, b) {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
}
const matVec = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
const isScaled = (s) => Array.isArray(s) && s.some((v) => Number.isFinite(v) && v !== 1);

/**
 * One vertex moved by the bones' poses (linear blend skinning). `poses[i]` is bone i's change from rest as
 * { q: [x, y, z, w], t: [x, y, z] } (a turn about the bone's head, then a move); a missing pose is rest. A bone with a
 * parent also follows its parent's pose (worldPoses). Pass `worldPoses(bones, poses)` as `whole` when posing many vertices.
 *
 * @param {number[]} p - The vertex at rest.  @param {number[]} joints4 - Its four bone indices.  @param {number[]} weights4 - Their weights.
 * @param {{ head: number[] }[]} bones  @param {({ q?: number[], t?: number[] } | undefined)[]} poses
 * @param {{ q: number[], t: number[] }[]} [whole]
 */
export function poseVertex(p, joints4, weights4, bones, poses, whole = worldPoses(bones, poses)) {
  const out = [0, 0, 0];
  for (let k = 0; k < MAX_INFLUENCES; k++) {
    const w = weights4[k];
    if (!(w > 0)) continue;
    const m = whole[joints4[k]];
    const x = m ? (m.m ? matVec(m.m, p) : quatRotate(m.q, p)) : p, t = m ? m.t : [0, 0, 0];
    out[0] += w * (x[0] + t[0]); out[1] += w * (x[1] + t[1]); out[2] += w * (x[2] + t[2]);
  }
  return out;
}

/**
 * The bones' poses at time `t`, as poseVertex wants them: `{ q, t }` per bone (its keys' turn and move at `t`), undefined
 * for a bone with no keys (it stays at rest).
 * @param {{ anim?: object[] }[]} bones  @param {number} t - Seconds.
 */
export function bonePoses(bones, t) {
  return bones.map((b) => { const k = sampleKeys(b.anim, t); return k ? (isScaled(k.s) ? { q: k.q, t: k.p, s: k.s } : { q: k.q, t: k.p }) : undefined; });
}

/**
 * A whole mesh posed by the bones: every vertex through poseVertex. Positions are in the model's frame (where the bones
 * are), `joints` / `weights` are the 4-per-vertex arrays from skinWeights. Returns the new positions; the input is not touched.
 * @param {ArrayLike<number>} rest  @param {ArrayLike<number>} joints  @param {ArrayLike<number>} weights
 * @param {Parameters<typeof poseVertex>[3]} bones  @param {Parameters<typeof poseVertex>[4]} poses
 */
export function poseSkin(rest, joints, weights, bones, poses) {
  const n = Math.floor(rest.length / 3), out = new Float32Array(n * 3), whole = worldPoses(bones, poses);
  for (let v = 0; v < n; v++) {
    const at = poseVertex([rest[v * 3], rest[v * 3 + 1], rest[v * 3 + 2]], [joints[v * 4], joints[v * 4 + 1], joints[v * 4 + 2], joints[v * 4 + 3]], [weights[v * 4], weights[v * 4 + 1], weights[v * 4 + 2], weights[v * 4 + 3]], bones, poses, whole);
    out[v * 3] = at[0]; out[v * 3 + 1] = at[1]; out[v * 3 + 2] = at[2];
  }
  return out;
}

/** A short line about a skin, for the panel and the chat: vertices, bones used and how many fell back to the nearest bone. */
export function skinSummary(skin, boneCount) {
  const used = new Set();
  for (let i = 0; i < skin.weights.length; i++) if (skin.weights[i] > 0) used.add(skin.joints[i]);
  return { vertices: skin.vertices, bonesUsed: used.size, bones: boneCount, fallback: skin.fallback };
}

// ---------- GLB export: the skin written as glTF's joints, inverse bind matrices and skeleton ----------
const GLB_MAGIC = 0x46546c67, CHUNK_JSON = 0x4e4f534a, CHUNK_BIN = 0x004e4942;
const pad4 = (n) => (n + 3) & ~3;

/**
 * Splits a GLB into its JSON and binary chunk. Returns null for anything that is not a well-formed GLB 2 (never throws).
 * @param {ArrayBuffer | Uint8Array} glb
 * @returns {{ json: any, bin: Uint8Array } | null}
 */
/**
 * Reads a GLB file and extracts its JSON and binary chunks, preserving all glTF 2.0 extensions
 * (EXT_meshopt_compression, KHR_draco_mesh_compression, KHR_texture_basisu) in the JSON structure.
 * Returns null for invalid or non-GLB input.
 */
export function readGlb(glb) {
  try {
    const u8 = glb instanceof Uint8Array ? glb : new Uint8Array(glb), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (u8.byteLength < 20 || dv.getUint32(0, true) !== GLB_MAGIC || dv.getUint32(4, true) !== 2 || dv.getUint32(8, true) > u8.byteLength) return null;
    let json = null, bin = new Uint8Array(0);
    for (let at = 12; at + 8 <= dv.getUint32(8, true);) {
      const len = dv.getUint32(at, true), type = dv.getUint32(at + 4, true), end = at + 8 + len;
      if (end > u8.byteLength) return null;
      if (type === CHUNK_JSON && !json) {
        json = JSON.parse(new globalThis.TextDecoder().decode(u8.subarray(at + 8, end)));
        // Preserve all extensionsUsed and extensionsRequired arrays for meshopt, Draco, KTX2 support
        if (json.extensionsUsed && !Array.isArray(json.extensionsUsed)) json.extensionsUsed = [];
        if (json.extensionsRequired && !Array.isArray(json.extensionsRequired)) json.extensionsRequired = [];
      }
      else if (type === CHUNK_BIN && !bin.length) bin = u8.slice(at + 8, end);
      at = end;
    }
    return json ? { json, bin } : null;
  } catch { return null; }
}

/** A GLB from its JSON and binary chunk: both padded to 4 bytes (JSON with spaces, binary with zeros) as the spec asks. */
export function writeGlb(json, bin) {
  const j = new globalThis.TextEncoder().encode(JSON.stringify(json)), jLen = pad4(j.length), bLen = pad4(bin.length);
  const out = new Uint8Array(12 + 8 + jLen + (bin.length ? 8 + bLen : 0)), dv = new DataView(out.buffer);
  dv.setUint32(0, GLB_MAGIC, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true);
  dv.setUint32(12, jLen, true); dv.setUint32(16, CHUNK_JSON, true);
  out.fill(0x20, 20, 20 + jLen); out.set(j, 20);
  if (bin.length) { const at = 20 + jLen; dv.setUint32(at, bLen, true); dv.setUint32(at + 4, CHUNK_BIN, true); out.set(bin, at + 8); }
  return out.buffer;
}

/**
 * The inverse bind matrix of every bone for one mesh, column-major, 16 numbers each. A joint sits at its bone's head
 * (no turn) under the model's node, so its bind matrix is a move to the head; the mesh's own place in the model
 * (`meshMatrix`) is folded in because glTF ignores the skinned mesh node's transform: head^-1 * meshMatrix.
 * @param {{ head: number[] }[]} bones  @param {ArrayLike<number>} meshMatrix - 16 numbers, column-major.
 */
export function inverseBindMatrices(bones, meshMatrix) {
  const m = Array.from({ length: 16 }, (_, i) => num(meshMatrix?.[i], i % 5 === 0 ? 1 : 0)), out = new Float32Array(bones.length * 16);
  bones.forEach((b, i) => {
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[i * 16 + 4 * c + r] = m[4 * c + r] - (r < 3 ? b.head[r] * m[4 * c + 3] : 0);
  });
  return out;
}

/**
 * Adds the skeleton to a GLB written by the exporter. Every node whose `extras.kesherSkin.m` holds the mesh's 16-number
 * matrix (in the model's frame) and that has a mesh gets a skin: the bones become joint nodes (named by id, at the bone's
 * head) under the scene's one root node (or the scene when there are several), the skin lists them with their inverse
 * bind matrices (an accessor in the binary chunk) and names that root as `skeleton`. Meshes with the same matrix share one
 * skin. Bones with keys also get an animation (joint translation = head + move, rotation, sampled `fps` times a second over
 * `duration` seconds), added to the animation the exporter wrote (named "kesher") or as a new one. Returns the GLB unchanged when there are no bones or no marked mesh, or the input is not a GLB.
 *
 * @param {ArrayBuffer | Uint8Array} glb  @param {ReturnType<typeof cleanBones>} bones
 * @param {{ duration?: number, fps?: number }} [clip]
 * @returns {ArrayBuffer | Uint8Array}
 */
export function addSkinToGlb(glb, bones, clip = {}) {
  const read = readGlb(glb), list = cleanBones(bones);
  if (!read || !list.length) return glb;
  const { json } = read, nodes = json.nodes;
  const marked = Array.isArray(nodes) ? nodes.map((n, i) => [n, i]).filter(([n]) => n?.mesh !== undefined && n.extras?.kesherSkin?.m?.length === 16) : [];
  if (!marked.length) return glb;
  json.scenes ??= [{ nodes: [] }];
  const scene = json.scenes[json.scene ?? 0] ?? json.scenes[0];
  scene.nodes ??= [];
  const root = scene.nodes.length === 1 ? scene.nodes[0] : -1;
  const first = nodes.length;
  // A joint sits at its bone's head, relative to its parent joint's head; bones with no parent go under the root (or the scene).
  const slot = new Map(list.map((b, i) => [b.id, i])), parentOf = (b) => (b.parent ? list[slot.get(b.parent)] : undefined);
  list.forEach((b) => { const up = parentOf(b)?.head ?? [0, 0, 0]; nodes.push({ name: b.id, translation: [b.head[0] - up[0], b.head[1] - up[1], b.head[2] - up[2]], extras: { kesherBone: true } }); });
  const joints = list.map((_, i) => first + i);
  list.forEach((b, i) => { if (b.parent) (nodes[first + slot.get(b.parent)].children ??= []).push(joints[i]); });
  const tops = joints.filter((_, i) => !list[i].parent);
  if (root >= 0) (nodes[root].children ??= []).push(...tops); else scene.nodes.push(...tops);

  json.buffers ??= [{ byteLength: 0 }];
  json.bufferViews ??= []; json.accessors ??= []; json.skins ??= [];
  const parts = [read.bin], skinOf = new Map();
  let size = pad4(read.bin.length);
  for (const [n] of marked) {
    const m = n.extras.kesherSkin.m.map((v) => num(v, 0)), key = m.join(",");
    if (!skinOf.has(key)) {
      const ibm = inverseBindMatrices(list, m), bytes = new Uint8Array(ibm.buffer);
      parts.push(new Uint8Array(size - parts.reduce((s, p) => s + p.length, 0)), bytes);
      json.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: bytes.length });
      json.accessors.push({ bufferView: json.bufferViews.length - 1, componentType: 5126, count: list.length, type: "MAT4" });
      size += bytes.length;
      json.skins.push({ name: "kesher", joints, inverseBindMatrices: json.accessors.length - 1, ...(root >= 0 ? { skeleton: root } : {}) });
      skinOf.set(key, json.skins.length - 1);
    }
    n.skin = skinOf.get(key);
    n.extras = { ...n.extras, kesherSkin: true }; // the matrix was only a message to this builder
  }
  // Bone animation: one shared time accessor, then a translation and a rotation sampler per animated bone.
  const animated = list.map((b, i) => [b, i]).filter(([b]) => b.anim?.length);
  if (animated.length) {
    const fps = Math.min(120, Math.max(1, Math.round(num(clip.fps, 30)))), d = Math.max(0.1, num(clip.duration, Math.max(...animated.map(([b]) => b.anim[b.anim.length - 1].t))));
    const times = Array.from({ length: Math.ceil(d * fps) + 1 }, (_, i) => Math.min(d, i / fps));
    const addData = (data, type, extra = {}) => {
      const bytes = new Uint8Array(data.buffer);
      parts.push(new Uint8Array(size - parts.reduce((t, p) => t + p.length, 0)), bytes);
      json.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: bytes.length });
      json.accessors.push({ bufferView: json.bufferViews.length - 1, componentType: 5126, count: data.length / ({ SCALAR: 1, VEC3: 3, VEC4: 4 }[type]), type, ...extra });
      size += bytes.length;
      return json.accessors.length - 1;
    };
    const input = addData(new Float32Array(times), "SCALAR", { min: [times[0]], max: [times[times.length - 1]] });
    json.animations ??= [];
    const anim = json.animations.find((a) => a.name === "kesher") ?? (json.animations.push({ name: "kesher", samplers: [], channels: [] }), json.animations[json.animations.length - 1]);
    anim.samplers ??= []; anim.channels ??= [];
    for (const [b, i] of animated) {
      const move = [], turn = [];
      const up = parentOf(b)?.head ?? [0, 0, 0]; // the joint's own place is relative to its parent's head
      for (const t of times) { const k = sampleKeys(b.anim, t); move.push(b.head[0] - up[0] + k.p[0], b.head[1] - up[1] + k.p[1], b.head[2] - up[2] + k.p[2]); turn.push(...k.q); }
      for (const [path, data, type] of [["translation", move, "VEC3"], ["rotation", turn, "VEC4"]]) {
        anim.samplers.push({ input, output: addData(new Float32Array(data), type), interpolation: "LINEAR" });
        anim.channels.push({ sampler: anim.samplers.length - 1, target: { node: joints[i], path } });
      }
    }
  }
  const bin = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { bin.set(p, at); at += p.length; }
  json.buffers[0].byteLength = size;
  return writeGlb(json, bin);
}
