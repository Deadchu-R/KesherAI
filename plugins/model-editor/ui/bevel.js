// The 3D editor's edge bevel (Blender's Bevel, 3ds Max's Chamfer) as pure logic (no three.js, no DOM): the user
// chooses edges of a triangle mesh and each is replaced by a narrow strip (a flat chamfer, or a rounded profile with
// several segments). Edges are named by their two welded corners ("a|b"; corners at the same place count as one, so a
// texture or normal seam never splits an edge); only an inside edge (shared by exactly two triangles) can be bevelled,
// the others are skipped and counted.
//
// How it works. Every corner on a chosen edge is split by the chosen edges around it into "sectors" (runs of
// triangles between two chosen edges). A sector's corner moves into its triangles by the width, so that it keeps the
// width's distance from both chosen edges (one chosen edge ends there: the corner stays and the strip tapers to it).
// A strip then joins the two sides of each chosen edge; the profile between them is a quadratic curve whose control
// point is the old corner (a quarter circle for a right angle), so a chain of chosen edges meets itself exactly. Where
// three or more chosen edges meet, the hole at the old corner is filled with a fan. Picture coordinates (uv) stay on
// their own corners; the strip takes the blend of its two sides.
// The tests (packages/core/src/bevel.test.ts) run this same file.
import { corners, weld } from "./subdivide.js";

/** Limits that keep a phone from freezing: segments in a profile, triangles in the result, the width as a share of the part's size (percent). */
export const LIMITS = { segments: [1, 8], tris: 200000, widthPct: [0.2, 25], inTris: 200000, inVerts: 600000 };

/** What `bevel` throws as `error.code` when it refuses: "input" (not a triangle mesh), "none" (no edge can be bevelled), "big" (too many triangles after), "bigInput" (the part itself has too many triangles or corners, checked before any work), "bones" (the part has bones). */
export class BevelError extends Error {
  constructor(code, message) { super(message); this.name = "BevelError"; this.code = code; }
}

/** The name of the edge between two welded corners (the same either way round). */
export const edgeKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Contour curves for the profile (Photoshop's Bevel contour, Blender's custom profile): three heights at 1/6, 1/3 and the
 * middle of the strip, from the flat chamfer (0) toward the old corner (1) or away from it (negative); the other half is
 * the mirror image, so chains of chosen edges still meet exactly. "round" is the usual quadratic curve.
 */
export const CONTOURS = { round: null, flat: [0, 0, 0], cove: [-0.28, -0.44, -0.5], bead: [0.55, 0.15, 0.55], step: [0.55, 0.55, 0.55] };

/** Three safe heights (-1 to 1) from anything, or null for the round profile. */
export function cleanContour(given) {
  if (!Array.isArray(given) || given.length !== 3) return null;
  return given.map((h) => (Number.isFinite(h) ? Math.min(1, Math.max(-1, h)) : 0));
}

/** The profile's height at `u` (0 to 1 across the strip): 2u(1-u) when `contour` is null, else straight lines through its points. */
export function contourAt(contour, u) {
  if (!contour) return 2 * u * (1 - u);
  const x = Math.min(u, 1 - u) * 6, i = Math.min(2, Math.max(0, Math.floor(x))), pts = [0, ...contour];
  return pts[i] + (pts[i + 1] - pts[i]) * Math.min(1, Math.max(0, x - i));
}

// ---------- small vector helpers on plain arrays ----------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const l = len(a); return l > 0 ? mul(a, 1 / l) : [0, 0, 0]; };

/** Checks a mesh = { positions, index?, uv? } and throws BevelError("input") when it is not a usable triangle mesh. */
function validate(mesh) {
  const pos = mesh?.positions;
  // The size first, from the lengths alone: nothing below (the finite scan, the edge map) runs on a huge mesh.
  if (pos && (pos.length / 3 > LIMITS.inVerts || (mesh.index ? mesh.index.length : pos.length / 3) / 3 > LIMITS.inTris)) throw new BevelError("bigInput", "Too many triangles in the part");
  if (!pos || pos.length < 9 || pos.length % 3 !== 0 || !pos.every?.call(pos, Number.isFinite)) throw new BevelError("input", "Not a triangle mesh");
  const idx = mesh.index, count = idx ? idx.length : pos.length / 3;
  if (count % 3 !== 0 || count < 3) throw new BevelError("input", "Not a triangle mesh");
  if (idx) for (let i = 0; i < idx.length; i++) if (!(idx[i] < pos.length / 3)) throw new BevelError("input", "A triangle names a corner that is not there");
  if (mesh.uv && mesh.uv.length !== (pos.length / 3) * 2) throw new BevelError("input", "The picture coordinates do not fit the corners");
}

/** The mesh's topology (welded corners, the edges and the triangles on each), kept per positions array so a click does not rebuild it. */
const cache = new WeakMap();
function topo(mesh) {
  const hit = cache.get(mesh.positions);
  if (hit && hit.src === mesh.index) return hit;
  validate(mesh);
  const pos = mesh.positions, n = pos.length / 3;
  const idx = corners(n, mesh.index), tc = idx.length / 3, w = weld(pos, n);
  const tri = new Uint32Array(tc * 3), ok = new Uint8Array(tc), edges = new Map();
  for (let t = 0; t < tc; t++) {
    const a = w[idx[t * 3]], b = w[idx[t * 3 + 1]], c = w[idx[t * 3 + 2]];
    tri[t * 3] = a; tri[t * 3 + 1] = b; tri[t * 3 + 2] = c;
    if (a === b || b === c || c === a) continue; // a flat sliver: copied as it is, never part of an edge
    ok[t] = 1;
    for (const [x, y] of [[a, b], [b, c], [c, a]]) {
      const k = edgeKey(x, y), e = edges.get(k);
      if (e) e.faces.push(t); else edges.set(k, { a: Math.min(x, y), b: Math.max(x, y), faces: [t] });
    }
  }
  const out = { src: mesh.index, idx, tc, w, tri, ok, edges };
  cache.set(mesh.positions, out);
  return out;
}
const P = (pos, v) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
/** A triangle's normal (not unit length: its length is twice the area). */
const faceN = (T, pos, t) => cross(sub(P(pos, T.tri[t * 3 + 1]), P(pos, T.tri[t * 3])), sub(P(pos, T.tri[t * 3 + 2]), P(pos, T.tri[t * 3])));

/**
 * The edge of triangle `tri` that is nearest to `point` (both in the mesh's own space), for choosing edges by a click.
 *
 * @param mesh - { positions, index? }.
 * @param tri - The triangle number (three.js's `faceIndex`).
 * @param point - [x, y, z] where the click hit.
 * @returns The edge's name, or null when that edge cannot be bevelled (an open border or shared by more than two triangles).
 */
export function edgeAt(mesh, tri, point) {
  const T = topo(mesh), pos = mesh.positions;
  if (!(tri >= 0 && tri < T.tc) || !T.ok[tri]) return null;
  let best = null, bd = Infinity;
  for (let j = 0; j < 3; j++) {
    const a = T.tri[tri * 3 + j], b = T.tri[tri * 3 + ((j + 1) % 3)];
    const pa = P(pos, a), ab = sub(P(pos, b), pa), l2 = dot(ab, ab);
    const s = l2 > 0 ? Math.min(1, Math.max(0, dot(sub(point, pa), ab) / l2)) : 0;
    const d = len(sub(point, add(pa, mul(ab, s))));
    if (d < bd) { bd = d; best = edgeKey(a, b); }
  }
  return T.edges.get(best)?.faces.length === 2 ? best : null;
}

/**
 * Every inside edge whose two triangles turn by at least `angleDeg` degrees (a "sharp" edge, as Blender's Select Sharp Edges).
 *
 * @param mesh - { positions, index? }.
 * @param angleDeg - 1 to 180.
 * @returns The edges' names.
 */
export function sharpEdges(mesh, angleDeg) {
  const T = topo(mesh), pos = mesh.positions, out = [];
  const limit = Math.cos((Math.min(180, Math.max(1, Number(angleDeg) || 30)) * Math.PI) / 180);
  for (const [k, e] of T.edges) {
    if (e.faces.length !== 2) continue;
    const n1 = unit(faceN(T, pos, e.faces[0])), n2 = unit(faceN(T, pos, e.faces[1]));
    if (dot(n1, n2) <= limit + 1e-9) out.push(k);
  }
  return out;
}

/** The chosen edges as line segments (x, y, z, x, y, z, …) for drawing; names that are not in the mesh are ignored. */
export function edgeLines(mesh, keys) {
  const T = topo(mesh), out = [];
  for (const k of keys) { const e = T.edges.get(k); if (e) out.push(...P(mesh.positions, e.a), ...P(mesh.positions, e.b)); }
  return Float32Array.from(out);
}

/** A new set with the edge `key` added, or taken out when it was there (a tap on a chosen edge un-chooses it). */
export function toggleEdge(set, key) {
  const next = new Set(set);
  if (next.has(key)) next.delete(key); else next.add(key);
  return next;
}

/** The width in the mesh's units for `pct` percent of `size` (the part's longest side), within LIMITS.widthPct. */
export function widthFor(size, pct) {
  const p = Math.min(LIMITS.widthPct[1], Math.max(LIMITS.widthPct[0], Number(pct) || 3));
  return (Number(size) || 0) * p / 100;
}

/** How many triangles the bevel of `edges` edges at `segments` segments adds at most (a strip is 2 per segment, a corner fan a few more). */
export const trisAdded = (edges, segments) => edges * (2 * segments + 4 * segments + 2);

/**
 * Bevels the chosen edges.
 *
 * @param mesh - { positions, index?, uv?, skinned?: true when the part has bones }.
 * @param keys - The chosen edges (names from `edgeAt` / `sharpEdges`); anything that is not an inside edge is skipped.
 * @param opts - { width: in the mesh's units (more than half a triangle's height is lowered), segments: 1 to 8, contour: three heights (see CONTOURS), none = round }.
 * @returns { positions, index, uv?, width (the one used), clamped (the width was lowered), beveled, skipped }, typed arrays; always indexed.
 * @throws BevelError with code "bones", "input", "none" or "big".
 */
export function bevel(mesh, keys, opts = {}) {
  if (mesh?.skinned) throw new BevelError("bones", "This part has bones");
  const T = topo(mesh), pos = mesh.positions, uvIn = mesh.uv ?? null;
  const seg = Math.round(Math.min(LIMITS.segments[1], Math.max(LIMITS.segments[0], Number(opts.segments) || 1)));
  const contour = cleanContour(opts.contour);
  const chosen = new Set();
  let skipped = 0;
  for (const k of new Set(keys)) { if (T.edges.get(k)?.faces.length === 2) chosen.add(k); else skipped++; }
  if (!chosen.size) throw new BevelError("none", "No edge can be bevelled");
  if (T.tc + trisAdded(chosen.size, seg) > LIMITS.tris * 1.05 && T.tc + chosen.size * (2 * seg) > LIMITS.tris) throw new BevelError("big", "Too many triangles");
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < pos.length; i++) { if (pos[i] < lo) lo = pos[i]; if (pos[i] > hi) hi = pos[i]; }
  const scale = hi - lo || 1;
  // The width: as asked, but never more than 0.45 of the smallest height of a triangle on a chosen edge (it would fold over).
  let width = Math.max(0, Number(opts.width) || 0);
  if (!(width > 0)) width = scale * 0.03;
  let tallest = Infinity;
  for (const k of chosen) for (const t of T.edges.get(k).faces) {
    const a = P(pos, T.tri[t * 3]), b = P(pos, T.tri[t * 3 + 1]), c = P(pos, T.tri[t * 3 + 2]);
    const longest = Math.max(len(sub(b, a)), len(sub(c, b)), len(sub(a, c)));
    tallest = Math.min(tallest, len(faceN(T, pos, t)) / (longest || 1));
  }
  const clamped = width > tallest * 0.45;
  if (clamped) width = tallest * 0.45;

  // Chosen edges at each welded corner.
  const at = new Map();
  for (const k of chosen) { const e = T.edges.get(k); for (const v of [e.a, e.b]) { if (!at.has(v)) at.set(v, []); at.get(v).push(k); } }
  // Sectors: for a corner with two or more chosen edges, the runs of triangles between them, and where each run's corner goes.
  const sector = new Map(); // `${corner}:${triangle}` -> { id, pos }
  for (const [v, ks] of at) {
    if (ks.length < 2) {
      // One chosen edge ends here: only its two triangles move their corner inward (along their own far side), the rest of the corner stays;
      // the thin gaps this leaves beside them are stitched below and the end is closed with a small fan.
      const e = T.edges.get(ks[0]), u = e.a === v ? e.b : e.a, tv = unit(sub(P(pos, u), P(pos, v)));
      for (const t of e.faces) {
        const c = [0, 1, 2].map((j) => T.tri[t * 3 + j]).find((x) => x !== v && x !== u), r = sub(P(pos, c), P(pos, v));
        sector.set(`${v}:${t}`, { id: `end${t}`, pos: add(P(pos, v), mul(unit(sub(r, mul(tv, dot(r, tv)))), width)) });
      }
      continue;
    }
    const faces = [];
    for (let t = 0; t < T.tc; t++) if (T.ok[t] && (T.tri[t * 3] === v || T.tri[t * 3 + 1] === v || T.tri[t * 3 + 2] === v)) faces.push(t);
    const root = new Map(faces.map((t) => [t, t]));
    const find = (t) => { while (root.get(t) !== t) { root.set(t, root.get(root.get(t))); t = root.get(t); } return t; };
    for (const t of faces) for (let j = 0; j < 3; j++) {
      const x = T.tri[t * 3 + j];
      if (x === v) continue;
      const k = edgeKey(v, x), e = T.edges.get(k);
      if (e.faces.length === 2 && !chosen.has(k)) root.set(find(e.faces[0]), find(e.faces[1]));
    }
    const pull = new Map(); // component -> the in-triangle unit directions away from the chosen edges that bound it
    for (const k of ks) {
      const e = T.edges.get(k), u = e.a === v ? e.b : e.a, tv = unit(sub(P(pos, u), P(pos, v)));
      for (const t of e.faces) {
        const c = [0, 1, 2].map((j) => T.tri[t * 3 + j]).find((x) => x !== v && x !== u), r = sub(P(pos, c), P(pos, v));
        const d = unit(sub(r, mul(tv, dot(r, tv))));
        const g = find(t);
        if (!pull.has(g)) pull.set(g, []);
        pull.get(g).push(d);
      }
    }
    for (const t of faces) {
      const g = find(t), ds = pull.get(g) ?? [];
      let x = [0, 0, 0];
      if (ds.length === 1) x = mul(ds[0], width);
      else if (ds.length >= 2) x = mul(ds.slice(1).reduce((s, d) => add(s, d), ds[0]), width / Math.max(0.3, 1 + dot(ds[0], ds[1])));
      if (len(x) > width * 3) x = mul(unit(x), width * 3);
      sector.set(`${v}:${t}`, { id: g, pos: add(P(pos, v), x) });
    }
  }

  // The result's corners: a triangle's corner is shared by the triangles that use the same original corner in the same sector.
  const outPos = [], outUv = [], made = new Map();
  const make = (key, p, uv) => {
    let id = made.get(key);
    if (id === undefined) { id = outPos.length / 3; made.set(key, id); outPos.push(p[0], p[1], p[2]); if (uvIn) outUv.push(uv?.[0] ?? 0, uv?.[1] ?? 0); }
    return id;
  };
  const corner = (t, j) => {
    const i = T.idx[t * 3 + j], s = sector.get(`${T.tri[t * 3 + j]}:${t}`);
    return make(`${i}:${s ? s.id : -1}`, s ? s.pos : P(pos, i), uvIn ? [uvIn[i * 2], uvIn[i * 2 + 1]] : null);
  };
  const out = [];
  for (let t = 0; t < T.tc; t++) out.push(corner(t, 0), corner(t, 1), corner(t, 2));
  const diag2 = scale * scale * 1e-20;
  const place = (id) => [outPos[id * 3], outPos[id * 3 + 1], outPos[id * 3 + 2]];
  /** A triangle of the result, turned to face `ref`, left out when it has no area. */
  const emit = (a, b, c, ref) => {
    const n = cross(sub(place(b), place(a)), sub(place(c), place(a)));
    if (dot(n, n) <= diag2 * scale * scale) return;
    if (dot(n, ref) < 0) out.push(a, c, b); else out.push(a, b, c);
  };

  // Strips: one per chosen edge, from its two sides' corner at each end, along a profile of seg segments.
  const rails = new Map(); // `${edge}:${corner}` -> ids from the first triangle's side to the second's
  for (const k of chosen) {
    const e = T.edges.get(k), [f1, f2] = e.faces;
    const ref = add(faceN(T, pos, f1), faceN(T, pos, f2));
    for (const v of [e.a, e.b]) {
      const j1 = [0, 1, 2].find((j) => T.tri[f1 * 3 + j] === v), j2 = [0, 1, 2].find((j) => T.tri[f2 * 3 + j] === v);
      const L = corner(f1, j1), R = corner(f2, j2), pl = place(L), pr = place(R), V = P(pos, v);
      const ids = [L];
      for (let s = 1; s < seg; s++) {
        const u = s / seg, mid = mul(add(pl, pr), 0.5), p = add(add(mul(pl, 1 - u), mul(pr, u)), mul(sub(V, mid), contourAt(contour, u)));
        ids.push(make(`${k}:${v}:${s}`, p, uvIn ? [(outUv[L * 2] * (1 - u)) + outUv[R * 2] * u, (outUv[L * 2 + 1] * (1 - u)) + outUv[R * 2 + 1] * u] : null));
      }
      ids.push(R);
      rails.set(`${k}:${v}`, ids);
    }
    const A = rails.get(`${k}:${e.a}`), B = rails.get(`${k}:${e.b}`);
    for (let s = 0; s < seg; s++) { emit(A[s], B[s], B[s + 1], ref); emit(A[s], B[s + 1], A[s + 1], ref); }
  }

  // The end of a chosen edge that stops at a corner: the strip's last profile is closed to the corner's own place by a fan,
  // and the neighbour of each moved triangle (which kept the corner) is split where the moved corner now sits on its edge.
  const slots = new Map(); // triangle -> where its pieces start in `out`
  const pending = new Map(); // `${triangle}:${edge}` -> the triangle's corners on that edge and the moved corners that sit on it
  /** Notes that corner `m` now lies on the edge of `g` between `v` and `c`, next to `v`'s end (`a`, `b` are g's result corners there). */
  const mark = (g, v, c, a, b, m) => {
    const k = `${g}:${edgeKey(v, c)}`, e = pending.get(k) ?? { g, ends: [] };
    e.ends.push({ id: a, other: b, m });
    pending.set(k, e);
  };
  /** Splits the triangles noted by `mark`: along the edge, in order from one end to the other, the same winding. */
  const splitMarked = () => {
    for (const { g, ends } of pending.values()) {
      const list = slots.get(g) ?? [g * 3], { id: p, other: q } = ends[0];
      for (const at0 of list) {
        const tri = [out[at0], out[at0 + 1], out[at0 + 2]];
        const ip = tri.indexOf(p), iq = tri.indexOf(q);
        if (ip < 0 || iq < 0) continue;
        const forward = tri[(ip + 1) % 3] === q, x = tri[3 - ip - iq];
        // The points along the edge in the triangle's own order: the first corner, the marks near it, the marks near the other, the last.
        const first = forward ? p : q, last = forward ? q : p;
        const near = (id) => ends.filter((e) => e.id === id).map((e) => e.m);
        const chain = [first, ...near(first), ...near(last), last];
        const fan = [];
        for (let i = 0; i + 1 < chain.length; i++) fan.push([chain[i], chain[i + 1], x]);
        // The cyclic order (first, last, x) or (last, x, first) is what the old triangle had: keep it.
        const pieces = fan.map(([u, w]) => (forward ? [u, w, x] : [x, u, w]).slice());
        out.splice(at0, 3, ...pieces[0]);
        for (const piece of pieces.slice(1)) { list.push(out.length); out.push(...piece); }
        slots.set(g, list);
        break;
      }
    }
  };
  for (const [v, ks] of at) {
    if (ks.length !== 1) continue;
    const e = T.edges.get(ks[0]), [f1, f2] = e.faces, rail = rails.get(`${ks[0]}:${v}`);
    const ref = add(faceN(T, pos, f1), faceN(T, pos, f2));
    const hub = make(`end:${v}`, P(pos, v), null);
    if (uvIn) { outUv[hub * 2] = outUv[rail[0] * 2]; outUv[hub * 2 + 1] = outUv[rail[0] * 2 + 1]; }
    for (let s = 0; s < rail.length - 1; s++) emit(hub, rail[s], rail[s + 1], ref);
    for (const t of [f1, f2]) for (let j = 0; j < 3; j++) {
      const c = T.tri[t * 3 + j];
      if (c === v || c === (e.a === v ? e.b : e.a)) continue;
      const k = edgeKey(v, c), g = T.edges.get(k).faces.find((x) => x !== t);
      if (g === undefined || T.edges.get(k).faces.length !== 2) continue;
      const jv = [0, 1, 2].find((x) => T.tri[g * 3 + x] === v), jc = [0, 1, 2].find((x) => T.tri[g * 3 + x] === c);
      mark(g, v, c, corner(g, jv), corner(g, jc), corner(t, [0, 1, 2].find((x) => T.tri[t * 3 + x] === v)));
    }
  }
  splitMarked();

  // Corners where three or more chosen edges meet: the ring of strip ends around the old corner is filled with a fan.
  for (const [v, ks] of at) {
    if (ks.length < 3) continue;
    const chains = ks.map((k) => {
      const [f1, f2] = T.edges.get(k).faces;
      return { ids: rails.get(`${k}:${v}`), from: sector.get(`${v}:${f1}`)?.id, to: sector.get(`${v}:${f2}`)?.id };
    });
    const ring = [], used = new Set([0]);
    let cur = chains[0].to;
    ring.push(...chains[0].ids.slice(0, -1));
    const first = chains[0].from;
    while (used.size < chains.length) {
      const i = chains.findIndex((c, n) => !used.has(n) && (c.from === cur || c.to === cur));
      if (i < 0) break;
      used.add(i);
      if (chains[i].from === cur) { ring.push(...chains[i].ids.slice(0, -1)); cur = chains[i].to; } else { ring.push(...[...chains[i].ids].reverse().slice(0, -1)); cur = chains[i].from; }
    }
    if (used.size < chains.length || cur !== first || ring.length < 3) continue; // not a closed ring (an open border here): left as it is
    let ref = [0, 0, 0];
    for (let t = 0; t < T.tc; t++) if (T.ok[t] && (T.tri[t * 3] === v || T.tri[t * 3 + 1] === v || T.tri[t * 3 + 2] === v)) ref = add(ref, faceN(T, pos, t));
    if (ring.length === 3) { emit(ring[0], ring[1], ring[2], ref); continue; }
    let c = [0, 0, 0];
    for (const id of ring) c = add(c, place(id));
    const hub = make(`hub:${v}`, mul(c, 1 / ring.length), uvIn ? [outUv[ring[0] * 2], outUv[ring[0] * 2 + 1]] : null);
    for (let i = 0; i < ring.length; i++) emit(hub, ring[i], ring[(i + 1) % ring.length], ref);
  }
  if (out.length / 3 > LIMITS.tris) throw new BevelError("big", "Too many triangles");
  return { positions: Float32Array.from(outPos), index: Uint32Array.from(out), ...(uvIn ? { uv: Float32Array.from(outUv) } : {}), width, clamped, beveled: chosen.size, skipped };
}

// ---------- words (the part's task bar and the chat) ----------
/**
 * A bevel request from the model's JSON (or anything), cleaned: { width: percent of the part's size, segments, angle } or null when it asks for none.
 * `bevel` may be true (the defaults), a number (the width in percent) or an object.
 */
export function cleanBevelPlan(given) {
  if (given === null || given === undefined || given === false) return null;
  const g = typeof given === "object" ? given : { width: given === true ? undefined : given };
  const num = (v, [lo, hi], d) => { const n = Number(v); return Number.isFinite(n) && v !== null && v !== "" ? Math.min(hi, Math.max(lo, n)) : d; };
  return { width: num(g.width, LIMITS.widthPct, 3), segments: Math.round(num(g.segments, LIMITS.segments, 2)), angle: num(g.angle, [1, 180], 30) };
}

/**
 * A bevel request found in plain words (English or Hebrew) when the chat model is not there: "bevel the edges 5%",
 * "round the edges smoothly", "חתוך פינות", "עגל את הקצוות". A number with % (or "אחוז") is the width; "smooth" / "round" / "עגל" asks for segments, "chamfer" / "flat" for one.
 *
 * @param words - The user's words.
 * @returns A cleaned plan (see cleanBevelPlan) or null when the words do not ask for a bevel.
 */
export function bevelFromWords(words) {
  const w = String(words ?? "").toLowerCase().slice(0, 500);
  if (!/bevel|chamfer|round(ed)? (off )?(the |all )?(edges|corners)|soften (the )?edges|שיפוע|חתוך פינות|חיתוך פינות|עגל|קצוות מעוגלים|ריכוך קצוות|רכך/.test(w)) return null;
  const pct = /(\d+(?:[.,]\d+)?)\s*(%|אחוז|percent)/i.exec(w);
  const seg = /(\d+)\s*(segments|steps|חלקים|מקטעים)/i.exec(w);
  const smooth = /round|smooth|soft|עגל|מעוגל|רכך|ריכוך/.test(w) && !/chamfer|flat/.test(w);
  return cleanBevelPlan({ width: pct ? Number(pct[1].replace(",", ".")) : undefined, segments: seg ? Number(seg[1]) : smooth ? 3 : /chamfer|flat|חתוך|חיתוך/.test(w) ? 1 : 2 });
}
