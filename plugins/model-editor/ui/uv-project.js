// The 3D editor's UV projection (Blender's Project from Box / Cylinder / Planar, Max's UVW Map, Maya's Planar / Cylindrical
// mapping) as pure logic: no three.js, no DOM. It gives a mesh picture coordinates (uv) from where its corners are, so it
// can be textured and painted. The same file runs in the editor's UV panel, in the chat tool `model_uv`
// (packages/core/src/model-uv-tool.ts) and in the tests (packages/core/src/model-uv.test.ts).
//
// Conventions: the picture's origin is its TOP-LEFT, v grows DOWNWARD (glTF's, and the one the editor's textures use), and a
// face seen from outside is never mirrored: its u grows to the viewer's right and its v down. Three kinds:
//   box         each triangle goes to the side of the box it faces most (six sides, each upright seen from outside);
//   planar      one flat projection along an axis (a front, side or top "photo" of the part);
//   cylindrical around an axis (u runs once round, v along the axis);
//   view        a flat projection along any view direction (`dir` + `up`, or a 4x4 view `matrix`), like Blender's
//               "Project From View": faces that look away get uv (0,0), or are projected too with `back: "keep"`.
// Sizing: by default each projection is fitted into the 0-1 square (box: six cells of a 3 x 2 sheet, one scale for all
// sides so the texture is equally sharp everywhere); with `tile` (a world size, e.g. 0.5 for a texture that repeats every
// half unit) it is not fitted: the picture repeats every `tile` units of the part, which is what a floor or a wall wants.
// A corner that is shared by triangles that need different coordinates (the edge of a box, the seam of a cylinder) is
// copied, so the result is a new indexed mesh and `remap` says which original corner each new corner came from (so
// normals, colours or anything else per corner can be copied along).

/** The projections. */
export const MODES = ["box", "planar", "cylindrical", "view"];

/** The axes a projection can use; "auto" picks the part's thinnest direction for planar and y (up) for cylindrical. */
export const AXES = ["auto", "x", "y", "z"];

/** The most triangles a projection works on (a bigger mesh is refused, not slowed down). */
export const LIMITS = { tris: 400000 };

/** A projection that could not run; `code` is "input" (bad mesh or option) or "big". */
export class UvError extends Error {
  /** @param {string} code  @param {string} message */
  constructor(code, message) { super(message); this.name = "UvError"; this.code = code; }
}

const AX = { x: 0, y: 1, z: 2 };
// How to look at a face whose outward normal is along an axis, `+1` or `-1`: [u axis, u sign, up axis, up sign] so that
// the face is upright and not mirrored seen from outside (right-handed, y up). Checked by the test (no mirrored triangle).
const SIDE = {
  0: { 1: [2, -1, 1, 1], "-1": [2, 1, 1, 1] },
  1: { 1: [0, 1, 2, -1], "-1": [0, 1, 2, 1] },
  2: { 1: [0, 1, 1, 1], "-1": [0, -1, 1, 1] },
};
const MARGIN = 0.02;

/** The box around the corners, or null for no corners or a damaged (non-finite) mesh. */
function boundsOf(pos) {
  const n = Math.floor(pos.length / 3);
  if (!n) return null;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) {
    const v = pos[i * 3 + a];
    if (!Number.isFinite(v)) return null;
    if (v < min[a]) min[a] = v;
    if (v > max[a]) max[a] = v;
  }
  return { min, max };
}

/** The axis (0, 1 or 2) named by `axis`, with "auto" resolved from the box: `fallback` for cylindrical, the thinnest for planar. */
function axisOf(axis, b, fallback) {
  if (axis in AX) return AX[axis];
  if (fallback !== undefined) return fallback;
  const ext = [0, 1, 2].map((a) => b.max[a] - b.min[a]);
  return ext.indexOf(Math.min(...ext));
}

/** Unit right, up and forward vectors of a view: from a column-major 4x4 view matrix, or from `dir` and `up`. */
function viewBasis(o) {
  const unit = (v, what) => {
    if ((!Array.isArray(v) && !ArrayBuffer.isView(v)) || v.length < 3 || ![0, 1, 2].every((a) => Number.isFinite(v[a]))) throw new UvError("input", `${what} must be three numbers`);
    const l = Math.hypot(v[0], v[1], v[2]);
    if (l < 1e-9) throw new UvError("input", `${what} is zero`);
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const cross = (a, c) => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
  if (o.matrix !== undefined) {
    const m = o.matrix;
    if (!m || m.length < 16 || !Array.from(m).slice(0, 16).every(Number.isFinite)) throw new UvError("input", "matrix must be 16 numbers");
    return { right: unit([m[0], m[4], m[8]], "matrix right"), up: unit([m[1], m[5], m[9]], "matrix up"), fwd: unit([-m[2], -m[6], -m[10]], "matrix forward") };
  }
  if (o.dir === undefined) throw new UvError("input", "View mode needs dir (or matrix)");
  const fwd = unit(o.dir, "dir");
  let right = cross(fwd, unit(o.up ?? [0, 1, 0], "up"));
  // up along the view: pick another one
  if (Math.hypot(...right) < 1e-6) right = cross(fwd, Math.abs(fwd[1]) < 0.9 ? [0, 1, 0] : [0, 0, -1]);
  right = unit(right, "right");
  return { right, up: cross(right, fwd), fwd };
}

/**
 * Projects the picture coordinates of a mesh.
 *
 * @param {{positions: ArrayLike<number>, index?: ArrayLike<number> | null}} mesh  Corners (x,y,z each) and the triangles
 *   (three corners each; without `index` every three corners are a triangle).
 * @param {string} mode  One of MODES.
 * @param {{axis?: string, tile?: number, dir?: number[], up?: number[], matrix?: ArrayLike<number>, back?: string}} [o]  `axis` x, y, z or auto (planar: the direction the picture is taken along;
 *   cylindrical: the cylinder's axis; ignored by box); `tile` a world size one picture covers (not fitted when above 0).
 *   View mode: `dir` is the way the camera looks, `up` its up vector (default y); or `matrix`, a column-major 4x4 view
 *   matrix (world to camera). `back` is "skip" (default: faces looking away get uv 0,0 and are counted in `skipped`) or "keep".
 * @returns {{positions: Float32Array, index: Uint32Array, uv: Float32Array, remap: Uint32Array, skipped?: number}} a new mesh: `remap[i]` is
 *   the original corner of new corner `i`; the input is not changed.
 * @throws {UvError} for a damaged mesh, an unknown mode or axis, or more than LIMITS.tris triangles.
 */
export function projectUV(mesh, mode, o = {}) {
  if (!MODES.includes(mode)) throw new UvError("input", `Unknown projection "${mode}"`);
  if (o.axis !== undefined && !AXES.includes(o.axis)) throw new UvError("input", `Unknown axis "${o.axis}"`);
  const pos = mesh.positions, n = Math.floor(pos.length / 3);
  const src = mesh.index && mesh.index.length ? mesh.index : null;
  const triCorners = src ? src.length : n;
  if (triCorners % 3 !== 0 || n < 3) throw new UvError("input", "The mesh has no whole triangles");
  if (triCorners / 3 > LIMITS.tris) throw new UvError("big", `More than ${LIMITS.tris} triangles`);
  const b = boundsOf(pos);
  if (!b) throw new UvError("input", "The mesh has a damaged corner");
  if (mode === "view" && o.back !== undefined && o.back !== "skip" && o.back !== "keep") throw new UvError("input", `Unknown back option "${o.back}"`);
  if (src) for (let i = 0; i < src.length; i++) if (!(src[i] >= 0 && src[i] < n)) throw new UvError("input", "A triangle points at a corner that is not there");
  const tile = Number.isFinite(o.tile) && o.tile > 0 ? o.tile : 0;
  const ext = [0, 1, 2].map((a) => b.max[a] - b.min[a]), span = Math.max(ext[0], ext[1], ext[2]) || 1;

  // Output corners: a corner and its variant (box side, cylinder seam shift) is made once.
  const outPos = [], outUv = [], remap = [], made = new Map(), outIndex = new Uint32Array(triCorners);
  const emit = (orig, variant, u, v) => {
    const key = orig * 8 + variant;
    let at = made.get(key);
    if (at === undefined) {
      at = remap.length; made.set(key, at); remap.push(orig);
      outPos.push(pos[orig * 3], pos[orig * 3 + 1], pos[orig * 3 + 2]);
      outUv.push(u, v);
    }
    return at;
  };
  const corner = (t, k) => (src ? src[t * 3 + k] : t * 3 + k);

  let skipped;
  if (mode === "view") {
    const { right, up, fwd } = viewBasis(o);
    const dot = (a, c) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
    const P = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    const keepBack = o.back === "keep", nt = triCorners / 3, front = new Uint8Array(nt);
    // Screen position of a corner: x to the right, y up.
    const scr = (i) => { const p = P(i); return [dot(p, right), dot(p, up)]; };
    let lo0 = Infinity, lo1 = Infinity, hi0 = -Infinity, hi1 = -Infinity;
    skipped = 0;
    for (let t = 0; t < nt; t++) {
      const c = [corner(t, 0), corner(t, 1), corner(t, 2)], p0 = P(c[0]);
      const e1 = P(c[1]).map((v, a) => v - p0[a]), e2 = P(c[2]).map((v, a) => v - p0[a]);
      const nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      // The normal points against the way we look: the face looks at us (an edge-on or empty triangle does not).
      front[t] = dot(nrm, fwd) < -1e-9 * Math.hypot(nrm[0], nrm[1], nrm[2]) ? 1 : 0;
      if (!front[t]) skipped++;
      if (front[t] || keepBack) for (const i of c) { const [x, y] = scr(i); lo0 = Math.min(lo0, x); hi0 = Math.max(hi0, x); lo1 = Math.min(lo1, y); hi1 = Math.max(hi1, y); }
    }
    const scale = tile ? 1 / tile : 1 / Math.max(hi0 - lo0, hi1 - lo1, 1e-12);
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
      const i = corner(t, k);
      if (!front[t] && !keepBack) { outIndex[t * 3 + k] = emit(i, 1, 0, 0); continue; }
      const [x, y] = scr(i);
      // v runs down the picture, so the top of the view is v = 0 (same as planar).
      outIndex[t * 3 + k] = emit(i, 0, tile ? x * scale : (x - lo0) * scale, tile ? -y * scale : (hi1 - y) * scale);
    }
  } else if (mode === "planar") {
    const ax = axisOf(o.axis ?? "auto", b), [ua, us, va, vs] = SIDE[ax][1];
    const at = (i) => [us * pos[i * 3 + ua], vs * pos[i * 3 + va]];
    // The picture's own box (in the sign-adjusted coordinates) to fit into 0-1 with one scale for both directions.
    const lo = [Math.min(us * b.min[ua], us * b.max[ua]), Math.min(vs * b.min[va], vs * b.max[va])];
    const hi = [Math.max(us * b.min[ua], us * b.max[ua]), Math.max(vs * b.min[va], vs * b.max[va])];
    const scale = tile ? 1 / tile : 1 / Math.max(hi[0] - lo[0], hi[1] - lo[1], 1e-12);
    for (let i = 0; i < n; i++) {
      const [p, q] = at(i);
      outPos.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
      remap.push(i);
      // v runs down the picture: the top of the part (largest "up") is v = 0.
      outUv.push(tile ? p * scale : (p - lo[0]) * scale, tile ? -q * scale : (hi[1] - q) * scale);
    }
    for (let i = 0; i < triCorners; i++) outIndex[i] = corner(Math.floor(i / 3), i % 3);
  } else if (mode === "box") {
    for (let t = 0; t < triCorners / 3; t++) {
      const c = [corner(t, 0), corner(t, 1), corner(t, 2)];
      const e1 = [0, 1, 2].map((a) => pos[c[1] * 3 + a] - pos[c[0] * 3 + a]), e2 = [0, 1, 2].map((a) => pos[c[2] * 3 + a] - pos[c[0] * 3 + a]);
      const nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      const ax = Math.abs(nrm[0]) >= Math.abs(nrm[1]) && Math.abs(nrm[0]) >= Math.abs(nrm[2]) ? 0 : Math.abs(nrm[1]) >= Math.abs(nrm[2]) ? 1 : 2;
      const sign = nrm[ax] < 0 ? -1 : 1, side = ax * 2 + (sign < 0 ? 1 : 0);
      const [ua, us, va, vs] = SIDE[ax][sign];
      for (let k = 0; k < 3; k++) {
        const i = c[k], p = us * pos[i * 3 + ua], q = vs * pos[i * 3 + va];
        let u, v;
        if (tile) { u = p / tile; v = -q / tile; }
        else {
          // 3 x 2 sheet, one scale for every side; a small margin keeps a brush or filtering from bleeding into the next side.
          const loP = Math.min(us * b.min[ua], us * b.max[ua]), loQ = Math.min(vs * b.min[va], vs * b.max[va]);
          u = (side % 3) / 3 + (MARGIN + (1 - 2 * MARGIN) * ((p - loP) / span)) / 3;
          v = Math.floor(side / 3) / 2 + (MARGIN + (1 - 2 * MARGIN) * (1 - (q - loQ) / span)) / 2;
        }
        outIndex[t * 3 + k] = emit(i, side, u, v);
      }
    }
  } else {
    const ax = axisOf(o.axis ?? "auto", b, 1);
    // Angle about the axis by the right-hand rule: about y z turns to x, about x y to z, about z x to y.
    const a1 = (ax + 1) % 3, a2 = (ax + 2) % 3; // the turn goes from a1 towards a2 (about y: z towards x)
    const cx = (b.min[a1] + b.max[a1]) / 2, cy = (b.min[a2] + b.max[a2]) / 2;
    let meanR = 0;
    for (let i = 0; i < n; i++) meanR += Math.hypot(pos[i * 3 + a1] - cx, pos[i * 3 + a2] - cy);
    meanR = Math.max(meanR / n, 1e-9);
    const turn = tile ? (2 * Math.PI * meanR) / tile : 1; // the picture's width of one full turn
    const rawU = (i) => (Math.atan2(pos[i * 3 + a2] - cy, pos[i * 3 + a1] - cx) / (2 * Math.PI) + 0.5) * turn;
    const along = (i) => pos[i * 3 + ax];
    const vOf = (i) => (tile ? -along(i) / tile : 1 - (along(i) - b.min[ax]) / Math.max(ext[ax], 1e-12));
    for (let t = 0; t < triCorners / 3; t++) {
      const c = [corner(t, 0), corner(t, 1), corner(t, 2)], us = c.map(rawU);
      // A triangle that crosses the seam has corners near 0 and near `turn`: lift the low ones by a turn so it stays whole.
      const wrap = Math.max(...us) - Math.min(...us) > turn / 2;
      for (let k = 0; k < 3; k++) {
        const lift = wrap && us[k] < turn / 2;
        outIndex[t * 3 + k] = emit(c[k], lift ? 1 : 0, us[k] + (lift ? turn : 0), vOf(c[k]));
      }
    }
  }
  return { positions: Float32Array.from(outPos), index: outIndex, uv: Float32Array.from(outUv), remap: Uint32Array.from(remap), ...(skipped === undefined ? {} : { skipped }) };
}

/**
 * Which triangles the picture coordinates turn the wrong way: 0 fine, 1 mirrored (the picture would be seen backwards
 * from outside, given triangles wound counter-clockwise from outside), 2 no area. In picture coordinates v runs DOWN, so
 * a triangle that is counter-clockwise in space shows clockwise-on-the-page when its picture is the right way round.
 *
 * @param {ArrayLike<number>} uv  u,v per corner.  @param {ArrayLike<number> | null} index  Triangle corners (none: every three).
 * @returns {Uint8Array} one flag per triangle
 */
export function uvFlips(uv, index) {
  const tris = Math.floor((index && index.length ? index.length : uv.length / 2) / 3), out = new Uint8Array(tris);
  const at = (t, k) => (index && index.length ? index[t * 3 + k] : t * 3 + k);
  for (let t = 0; t < tris; t++) {
    const [a, b, c] = [at(t, 0), at(t, 1), at(t, 2)];
    const area = (uv[b * 2] - uv[a * 2]) * (uv[c * 2 + 1] - uv[a * 2 + 1]) - (uv[c * 2] - uv[a * 2]) * (uv[b * 2 + 1] - uv[a * 2 + 1]);
    out[t] = Math.abs(area) < 1e-12 ? 2 : area > 0 ? 1 : 0;
  }
  return out;
}

/**
 * What a UV layout looks like in numbers, for the panel's one line: triangles, how many are mirrored or flat, how many
 * reach outside the 0-1 picture (a tiling texture does that on purpose) and the picture area they cover (the sum of the
 * triangles' areas; above 1 means some overlap or tiling).
 */
export function uvStats(uv, index) {
  const flips = uvFlips(uv, index), tris = flips.length, at = (t, k) => (index && index.length ? index[t * 3 + k] : t * 3 + k);
  let mirrored = 0, degenerate = 0, outside = 0, area = 0;
  for (let t = 0; t < tris; t++) {
    if (flips[t] === 1) mirrored++; else if (flips[t] === 2) degenerate++;
    const [a, b, c] = [at(t, 0), at(t, 1), at(t, 2)];
    area += Math.abs((uv[b * 2] - uv[a * 2]) * (uv[c * 2 + 1] - uv[a * 2 + 1]) - (uv[c * 2] - uv[a * 2]) * (uv[b * 2 + 1] - uv[a * 2 + 1])) / 2;
    for (const i of [a, b, c]) if (uv[i * 2] < -1e-6 || uv[i * 2] > 1 + 1e-6 || uv[i * 2 + 1] < -1e-6 || uv[i * 2 + 1] > 1 + 1e-6) { outside++; break; }
  }
  return { triangles: tris, mirrored, degenerate, outside, area };
}

/**
 * A checker picture (the standard way to see stretching and direction on a UV layout): `cells` x `cells` squares in two
 * tones with a small colour step across, so the picture's top-left corner (u = v = 0) and its direction can be told apart; the
 * cell at the origin is marked darker.
 *
 * @param {number} size  Pixels per side (8-2048).  @param {number} [cells]  Squares per side (2-64, default 8).
 * @returns {Uint8ClampedArray} RGBA, size * size * 4, row 0 the top
 */
export function checkerPixels(size, cells = 8) {
  const s = Math.min(2048, Math.max(8, Math.round(size) || 8)), c = Math.min(64, Math.max(2, Math.round(cells) || 8));
  const out = new Uint8ClampedArray(s * s * 4);
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const cx = Math.floor((x * c) / s), cy = Math.floor((y * c) / s), odd = (cx + cy) % 2;
    // The tone shifts a little from the top-left to the bottom-right, and the origin cell is darker.
    const base = odd ? 235 : 100, shade = Math.round(25 * ((cx + cy) / (2 * c))), mark = cx === 0 && cy === 0 ? -45 : 0;
    const r = base - shade + mark, g = base - (odd ? 0 : 10) - shade + mark, bl = base + (odd ? 0 : 20) + shade * 0 + mark;
    const o = (y * s + x) * 4;
    out[o] = r; out[o + 1] = g; out[o + 2] = bl; out[o + 3] = 255;
  }
  return out;
}

/**
 * The projection a sentence asks for ("box project the UVs", "unwrap it cylindrical", "project from the front, tile every
 * 0.5", "הקרנת UV גלילית"), or null when it is not about UVs. Hebrew and English. Without a shape word the box is used.
 *
 * @param {string} words
 * @returns {{mode: string, axis: string, tile: number} | null} `axis` is "auto" unless a view word or an axis is given; `tile` is 0 for fitted
 */
export function uvFromWords(words) {
  const w = String(words).toLowerCase();
  if (!/\buvs?\b|unwrap|texture coordinates|יו[\s-]?וי|פריסה|קואורדינטות (של )?(טקסטורה|תמונה)/.test(w)) return null;
  let mode = "box", axis = "auto";
  if (/cylind|גליל/.test(w)) mode = "cylindrical";
  else if (/planar|plane|flat|front|side view|from the side|top view|from above|from the top|מישור|שטוח|מלפנים|מהצד|מלמעלה/.test(w)) mode = "planar";
  if (/front|מלפנים|מקדימה/.test(w)) axis = "z";
  else if (/from the side|side view|מהצד/.test(w)) axis = "x";
  else if (/from above|top view|from the top|מלמעלה/.test(w)) axis = "y";
  const ax = /\b(?:along|around|axis|on)\s+([xyz])\b/.exec(w) ?? /ציר\s+([xyz])\b/.exec(w);
  if (ax) axis = ax[1];
  const t = /(?:tile[sd]?(?:\s+(?:every|of))?|every|repeat(?:s)?(?:\s+every)?|כל)\s*(\d+(?:\.\d+)?)/.exec(w);
  return { mode, axis, tile: t ? Math.min(1000, Math.max(0.001, Number(t[1]))) : 0 };
}

/**
 * The islands of a UV layout: groups of triangles that share corners (Blender's "UV islands"). A corner that two sides
 * copied (a box edge, a cylinder seam) is a seam, so the sides fall apart into islands of their own. Without an index
 * the corners are joined where their picture coordinates are exactly equal.
 *
 * @param {ArrayLike<number>} uv  u,v per corner.  @param {ArrayLike<number> | null} index  Triangle corners (none: every three).
 * @returns {{of: Int32Array, count: number}} `of[t]` is the island number (0..count-1) of triangle t
 */
export function uvIslands(uv, index) {
  const corners = uv.length / 2, tris = Math.floor((index && index.length ? index.length : corners) / 3);
  const at = (t, k) => (index && index.length ? index[t * 3 + k] : t * 3 + k);
  const parent = new Int32Array(corners).map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b); };
  if (!(index && index.length)) { // not indexed: equal coordinates are the same corner
    const seen = new Map();
    for (let i = 0; i < corners; i++) { const k = `${uv[i * 2]},${uv[i * 2 + 1]}`, j = seen.get(k); if (j === undefined) seen.set(k, i); else join(i, j); }
  }
  for (let t = 0; t < tris; t++) { join(at(t, 0), at(t, 1)); join(at(t, 1), at(t, 2)); }
  const ids = new Map(), of = new Int32Array(tris);
  for (let t = 0; t < tris; t++) { const r = find(at(t, 0)); if (!ids.has(r)) ids.set(r, ids.size); of[t] = ids.get(r); }
  return { of, count: ids.size };
}

/**
 * Packs the islands of a UV layout into the 0-1 square without overlap (Blender's Pack Islands, Maya's Layout, RizomUV's
 * Pack): every island keeps its shape and its size relative to the others (one scale for all, so the texture stays equally
 * sharp), is turned a quarter turn when that makes it lie flatter (never mirrored), and the lot is grown as large as a shelf
 * layout allows with `padding` between islands and at the edge, so a texture's neighbouring colours do not bleed. Corners
 * that no triangle uses are left alone. Pure: the old array is untouched.
 *
 * @param {ArrayLike<number>} uv  u,v per corner.  @param {ArrayLike<number> | null} index  Triangle corners (none: every three).
 * @param {{padding?: number, rotate?: boolean}} [o]  `padding` as a share of the picture (default 0.01, at most 0.05); `rotate` default true.
 * @returns {{uv: Float32Array, islands: number, scale: number, rotated: number, used: number}} `used` is the share of the square the islands cover (0-1)
 * @throws {UvError} when the layout has no triangle, a damaged number, or too many islands to pack with that padding
 */
export function packUV(uv, index, o = {}) {
  const { of, count } = uvIslands(uv, index);
  if (!count) throw new UvError("input", "The layout has no triangles");
  if (count > 50000) throw new UvError("big", "More than 50000 islands");
  const at = (t, k) => (index && index.length ? index[t * 3 + k] : t * 3 + k);
  const pad0 = Math.min(0.05, Math.max(0, Number.isFinite(o.padding) ? o.padding : 0.01)), rotate = o.rotate !== false;
  const box = Array.from({ length: count }, () => ({ u0: Infinity, v0: Infinity, u1: -Infinity, v1: -Infinity, corners: new Set() }));
  for (let t = 0; t < of.length; t++) for (let k = 0; k < 3; k++) {
    const c = at(t, k), u = uv[c * 2], v = uv[c * 2 + 1], b = box[of[t]];
    if (!Number.isFinite(u) || !Number.isFinite(v)) throw new UvError("input", "The layout has a damaged number");
    b.u0 = Math.min(b.u0, u); b.u1 = Math.max(b.u1, u); b.v0 = Math.min(b.v0, v); b.v1 = Math.max(b.v1, v); b.corners.add(c);
  }
  let turned = 0;
  const items = box.map((b, id) => {
    let w = b.u1 - b.u0, h = b.v1 - b.v0;
    const turn = rotate && h > w; if (turn) { [w, h] = [h, w]; turned++; }
    return { id, b, turn, w: Math.max(w, 1e-9), h: Math.max(h, 1e-9), x: 0, y: 0 };
  }).sort((a, b) => b.h - a.h || b.w - a.w || a.id - b.id);
  // Shelf layout at scale s: islands tallest first, left to right, a new shelf when the row is full; the gutter is `pad` all round.
  const layout = (s, pad) => {
    let x = pad, y = pad, row = 0;
    for (const it of items) {
      const w = it.w * s, h = it.h * s;
      if (x + w + pad > 1 + 1e-12) { x = pad; y += row + pad; row = 0; }
      if (x + w + pad > 1 + 1e-12) return false;
      it.x = x; it.y = y; x += w + pad; row = Math.max(row, h);
    }
    return y + row + pad <= 1 + 1e-12;
  };
  let pad = pad0, lo = 0, hi = 1 / Math.max(...items.map((i) => Math.max(i.w, i.h)));
  for (let tries = 0; tries < 8; tries++, pad /= 2) { if (layout(hi * 1e-9, pad)) break; if (tries === 7) throw new UvError("big", "Too many islands to pack with that padding"); }
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (layout(mid, pad)) lo = mid; else hi = mid; }
  const scale = lo; layout(scale, pad);
  const out = Float32Array.from(uv);
  let area = 0;
  for (const it of items) {
    const { b } = it;
    area += it.w * scale * it.h * scale;
    for (const c of b.corners) {
      const u = uv[c * 2], v = uv[c * 2 + 1];
      // A quarter turn (x, y) -> (y, -x) keeps the picture the right way round; then it is moved to its place.
      const nu = it.turn ? v - b.v0 : u - b.u0, nv = it.turn ? b.u1 - u : v - b.v0;
      out[c * 2] = it.x + nu * scale; out[c * 2 + 1] = it.y + nv * scale;
    }
  }
  return { uv: out, islands: count, scale, rotated: turned, used: Math.min(1, area) };
}
