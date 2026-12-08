// The 3D editor's bones and skinning basics as pure logic (no three.js, no DOM). A bone is a segment from `head` to
// `tail` with an envelope: every point within `radius` of the segment is fully the bone's, and the pull fades out over
// the next `falloff` radii (Blender's "envelope" weights, glTF's JOINTS_0 / WEIGHTS_0 layout). `skinWeights` turns bones
// and a mesh's vertex positions into at most four influences per vertex, weights adding up to 1; `poseVertex` moves a
// vertex by the bones' poses (linear blend skinning), for the tests and the chat. editor.js only holds the bones and
// calls these; nothing here throws on bad data. `addSkinToGlb` is the export side: it takes the GLB the exporter wrote
// (meshes already carry JOINTS_0 / WEIGHTS_0) and adds the joint nodes, a skin per skinned mesh (joints, inverse bind
// matrices, skeleton) as plain bytes, so it is tested without three.js by writing a GLB and reading it back.
import { quatRotate, restoreKeys, sampleKeys } from "./animation.js";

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
 * A bone's `anim` (its keys on the timeline: `p` is a move, `r` a turn in degrees about the head, `s` is not used) is kept as
 * animation.js cleans it, and left out when it has none.
 * @returns {{ id: string, head: number[], tail: number[], radius: number, falloff: number, anim?: object[] }[]}
 */
export function cleanBones(data) {
  const seen = new Set(), out = [];
  for (const b of Array.isArray(data) ? data.slice(0, MAX_BONES * 4) : []) {
    const head = vec(b?.head), tail = vec(b?.tail), id = typeof b?.id === "string" ? b.id.slice(0, 60) : "";
    if (!id || seen.has(id) || !head || !tail) continue;
    seen.add(id);
    const anim = restoreKeys(b.anim);
    out.push({ id, head, tail, radius: Math.max(1e-4, num(b.radius, 0.1)), falloff: Math.min(10, Math.max(0.1, num(b.falloff, 1))), ...(anim.length ? { anim } : {}) });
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

/**
 * The bones' poses at time `t`, as poseVertex wants them: `{ q, t }` per bone (its keys' turn and move at `t`), undefined
 * for a bone with no keys (it stays at rest).
 * @param {{ anim?: object[] }[]} bones  @param {number} t - Seconds.
 */
export function bonePoses(bones, t) {
  return bones.map((b) => { const k = sampleKeys(b.anim, t); return k ? { q: k.q, t: k.p } : undefined; });
}

/**
 * A whole mesh posed by the bones: every vertex through poseVertex. Positions are in the model's frame (where the bones
 * are), `joints` / `weights` are the 4-per-vertex arrays from skinWeights. Returns the new positions; the input is not touched.
 * @param {ArrayLike<number>} rest  @param {ArrayLike<number>} joints  @param {ArrayLike<number>} weights
 * @param {Parameters<typeof poseVertex>[3]} bones  @param {Parameters<typeof poseVertex>[4]} poses
 */
export function poseSkin(rest, joints, weights, bones, poses) {
  const n = Math.floor(rest.length / 3), out = new Float32Array(n * 3);
  for (let v = 0; v < n; v++) {
    const at = poseVertex([rest[v * 3], rest[v * 3 + 1], rest[v * 3 + 2]], [joints[v * 4], joints[v * 4 + 1], joints[v * 4 + 2], joints[v * 4 + 3]], [weights[v * 4], weights[v * 4 + 1], weights[v * 4 + 2], weights[v * 4 + 3]], bones, poses);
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
export function readGlb(glb) {
  try {
    const u8 = glb instanceof Uint8Array ? glb : new Uint8Array(glb), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (u8.byteLength < 20 || dv.getUint32(0, true) !== GLB_MAGIC || dv.getUint32(4, true) !== 2 || dv.getUint32(8, true) > u8.byteLength) return null;
    let json = null, bin = new Uint8Array(0);
    for (let at = 12; at + 8 <= dv.getUint32(8, true);) {
      const len = dv.getUint32(at, true), type = dv.getUint32(at + 4, true), end = at + 8 + len;
      if (end > u8.byteLength) return null;
      if (type === CHUNK_JSON && !json) json = JSON.parse(new globalThis.TextDecoder().decode(u8.subarray(at + 8, end)));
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
  list.forEach((b) => nodes.push({ name: b.id, translation: b.head.slice(), extras: { kesherBone: true } }));
  const joints = list.map((_, i) => first + i);
  if (root >= 0) (nodes[root].children ??= []).push(...joints); else scene.nodes.push(...joints);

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
      for (const t of times) { const k = sampleKeys(b.anim, t); move.push(b.head[0] + k.p[0], b.head[1] + k.p[1], b.head[2] + k.p[2]); turn.push(...k.q); }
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
