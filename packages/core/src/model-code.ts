/**
 * Model as code (Roee, 20.12; the idea of GeoMeshy, MIT, github.com/LucasLuchetta/GeoMeshy): the agent writes a small
 * JavaScript `build(api)` that returns a triangle mesh, KesherAI renders fixed views into one sheet, measures the mesh
 * against JSON checks, and exports GLB / OBJ / STL. Everything here is pure arithmetic (no Python, no GPU, no download),
 * the lightest runtime for primitive-built props; GeoMeshy itself stays an optional side app (model-code-geomeshy.ts).
 *
 * Y is up, units are metres. A mesh is `{ positions: number[] (x,y,z per vertex), index: number[] (3 per triangle) }`.
 */
import { crc32 as zcrc, deflateSync } from "node:zlib";
import { runInNewContext } from "node:vm";

/** A triangle mesh. */
export interface CodeMesh { positions: number[]; index: number[] }

/** The most triangles a built model may have (a runaway loop would otherwise fill the memory). */
export const MAX_CODE_TRIANGLES = 400_000;
/** How long (ms) the model's code may run. */
export const CODE_TIMEOUT_MS = 3000;
/** The fixed views of the render sheet, in sheet order (2 x 2). */
export const SHEET_VIEWS = ["front", "side", "top", "iso"] as const;

type V3 = [number, number, number];

/** @returns An empty mesh. */
const empty = (): CodeMesh => ({ positions: [], index: [] });

/**
 * Moves, scales or rotates a copy of a mesh.
 *
 * @param m - The mesh.  @param f - Maps one point to its new place.
 */
function mapPoints(m: CodeMesh, f: (p: V3) => V3): CodeMesh {
  const positions: number[] = [];
  for (let i = 0; i < m.positions.length; i += 3) positions.push(...f([m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!]));
  return { positions, index: m.index.slice() };
}

/** The building blocks the model's code gets as `api` (every one returns a new mesh; none changes its input). */
export interface CodeApi {
  /** A box `sx` x `sy` x `sz` centred on the origin. */
  box(sx: number, sy: number, sz: number): CodeMesh;
  /** A cylinder (a cone when `rTop` differs) along y, centred on the origin, with `seg` sides (3-128). */
  cylinder(r: number, h: number, seg?: number, rTop?: number): CodeMesh;
  /** A UV-sphere of radius `r` centred on the origin. */
  sphere(r: number, seg?: number): CodeMesh;
  /** A moved copy. */
  translate(m: CodeMesh, x: number, y: number, z: number): CodeMesh;
  /** A scaled copy (`sy`, `sz` default to `sx`). */
  scale(m: CodeMesh, sx: number, sy?: number, sz?: number): CodeMesh;
  /** A copy turned `deg` degrees around `axis`. */
  rotate(m: CodeMesh, axis: "x" | "y" | "z", deg: number): CodeMesh;
  /** One mesh from many. */
  merge(...parts: CodeMesh[]): CodeMesh;
}

/** @returns The building blocks, with the sizes checked (a bad number is an error the model can read). */
export function makeApi(): CodeApi {
  const num = (v: unknown, name: string): number => {
    if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${name} must be a finite number.`);
    return v;
  };
  const pos = (v: unknown, name: string): number => {
    const n = num(v, name);
    if (n <= 0 || n > 10_000) throw new Error(`${name} must be above 0 and at most 10000.`);
    return n;
  };
  const seg = (v: unknown, d: number): number => Math.min(128, Math.max(3, Math.round(typeof v === "number" && Number.isFinite(v) ? v : d)));
  const checked = (m: unknown, name: string): CodeMesh => {
    const c = m as Partial<CodeMesh> | undefined;
    if (!c || !Array.isArray(c.positions) || !Array.isArray(c.index)) throw new Error(`${name} needs a mesh made by the api.`);
    return c as CodeMesh;
  };
  return {
    box(sx, sy, sz) {
      const x = pos(sx, "sx") / 2, y = pos(sy, "sy") / 2, z = pos(sz, "sz") / 2;
      const positions = [-x, -y, -z, x, -y, -z, x, y, -z, -x, y, -z, -x, -y, z, x, -y, z, x, y, z, -x, y, z];
      const index = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
      return { positions, index };
    },
    cylinder(r, h, s, rTop) {
      const rb = pos(r, "r"), ht = pos(h, "h") / 2, rt = rTop === undefined ? rb : num(rTop, "rTop");
      if (rt < 0) throw new Error("rTop must not be negative.");
      const n = seg(s, 24), m = empty();
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        m.positions.push(Math.cos(a) * rb, -ht, Math.sin(a) * rb, Math.cos(a) * rt, ht, Math.sin(a) * rt);
      }
      m.positions.push(0, -ht, 0, 0, ht, 0);
      const cb = n * 2, ct = n * 2 + 1;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, b0 = i * 2, t0 = i * 2 + 1, b1 = j * 2, t1 = j * 2 + 1;
        m.index.push(b0, t1, b1, b0, t0, t1, cb, b1, b0);
        if (rt > 0) m.index.push(ct, t0, t1);
      }
      return m;
    },
    sphere(r, s) {
      const rad = pos(r, "r"), n = seg(s, 24), rows = Math.max(3, Math.floor(n / 2)), m = empty();
      for (let i = 0; i <= rows; i++) {
        const p = (i / rows) * Math.PI;
        for (let j = 0; j < n; j++) {
          const a = (j / n) * Math.PI * 2;
          m.positions.push(Math.sin(p) * Math.cos(a) * rad, Math.cos(p) * rad, Math.sin(p) * Math.sin(a) * rad);
        }
      }
      for (let i = 0; i < rows; i++) {
        for (let j = 0; j < n; j++) {
          const a = i * n + j, b = i * n + ((j + 1) % n), c = a + n, d = b + n;
          if (i > 0) m.index.push(a, d, b);
          if (i < rows - 1) m.index.push(a, c, d);
        }
      }
      return m;
    },
    translate: (m, x, y, z) => mapPoints(checked(m, "translate"), (p) => [p[0] + num(x, "x"), p[1] + num(y, "y"), p[2] + num(z, "z")]),
    scale(m, sx, sy, sz) {
      const a = num(sx, "sx"), b = sy === undefined ? a : num(sy, "sy"), c = sz === undefined ? a : num(sz, "sz");
      const out = mapPoints(checked(m, "scale"), (p) => [p[0] * a, p[1] * b, p[2] * c]);
      if (a * b * c < 0) for (let i = 0; i < out.index.length; i += 3) { const t = out.index[i + 1]!; out.index[i + 1] = out.index[i + 2]!; out.index[i + 2] = t; }
      return out;
    },
    rotate(m, axis, deg) {
      const a = (num(deg, "deg") * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
      if (axis !== "x" && axis !== "y" && axis !== "z") throw new Error("axis must be x, y or z.");
      return mapPoints(checked(m, "rotate"), ([x, y, z]) => axis === "x" ? [x, y * c - z * s, y * s + z * c] : axis === "y" ? [x * c + z * s, y, -x * s + z * c] : [x * c - y * s, x * s + y * c, z]);
    },
    merge(...parts) {
      const out = empty();
      for (const p of parts) {
        const m = checked(p, "merge"), base = out.positions.length / 3;
        for (const v of m.positions) out.positions.push(v);
        for (const i of m.index) out.index.push(i + base);
      }
      return out;
    },
  };
}

/**
 * Checks that a value is a usable mesh (right lengths, finite numbers, indices inside).
 *
 * @param m - The value `build` returned.
 * @returns A reason it is not, or undefined.
 */
export function meshProblem(m: unknown): string | undefined {
  const c = m as Partial<CodeMesh> | undefined;
  if (!c || !Array.isArray(c.positions) || !Array.isArray(c.index)) return "build(api) must return a mesh (use api.merge to join parts).";
  if (c.positions.length === 0 || c.positions.length % 3 || c.index.length === 0 || c.index.length % 3) return "The mesh is empty or its arrays have the wrong length.";
  if (c.index.length / 3 > MAX_CODE_TRIANGLES) return `The mesh has more than ${MAX_CODE_TRIANGLES} triangles.`;
  if (c.positions.some((v) => typeof v !== "number" || !Number.isFinite(v))) return "The mesh has a position that is not a finite number.";
  const n = c.positions.length / 3;
  if (c.index.some((i) => !Number.isInteger(i) || i < 0 || i >= n)) return "The mesh has an index outside its vertices.";
  return undefined;
}

/**
 * Runs the model's code in a fresh context with only `api` (no files, no network, no `require`), with a time limit.
 * A new context is not a security wall; it only stops the code reaching the server's own names by accident, and the
 * tool is a "write" tool that needs the usual approval.
 *
 * @param code - JavaScript that defines `function build(api) { return mesh }`.
 * @returns The mesh, or a message for the model.
 */
export function buildFromCode(code: string): { mesh: CodeMesh } | { error: string } {
  if (code.length > 200_000) return { error: "The code is too long (200 000 characters at most)." };
  try {
    const result = runInNewContext(`${code}\n;typeof build === "function" ? build(api) : (() => { throw new Error("Define function build(api) { ... return mesh; }"); })()`, { api: makeApi() }, { timeout: CODE_TIMEOUT_MS, microtaskMode: "afterEvaluate" });
    const mesh = { positions: Array.from((result as CodeMesh)?.positions ?? []), index: Array.from((result as CodeMesh)?.index ?? []) } as CodeMesh;
    const bad = meshProblem(mesh);
    return bad ? { error: bad } : { mesh };
  } catch (e) {
    return { error: `The code failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** One JSON check on the measurements. */
export interface MeasureCheck {
  /** A label for the report. */
  name?: string;
  /** What to read: `size.x|y|z`, `triangles`, `vertices`, `volume`, `area`, `watertight` (1 or 0), `min.y`, `max.y`. */
  metric: string;
  min?: number;
  max?: number;
  /** An exact value, within `tol` (default 1% of the value, at least 0.001). */
  equals?: number;
  tol?: number;
}

/** What {@link measureMesh} returns. */
export interface Measurements {
  vertices: number;
  triangles: number;
  min: V3;
  max: V3;
  size: V3;
  /** Enclosed volume (m³); meaningful only when watertight. */
  volume: number;
  area: number;
  /** Every edge is shared by exactly two triangles. */
  watertight: boolean;
}

/**
 * Measures a mesh.
 *
 * @param m - A valid mesh.
 */
export function measureMesh(m: CodeMesh): Measurements {
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k]!, m.positions[i + k]!); max[k] = Math.max(max[k]!, m.positions[i + k]!); }
  let volume = 0, area = 0;
  const edges = new Map<string, number>();
  const P = (i: number): V3 => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!];
  for (let t = 0; t < m.index.length; t += 3) {
    const [ia, ib, ic] = [m.index[t]!, m.index[t + 1]!, m.index[t + 2]!];
    const a = P(ia), b = P(ib), c = P(ic);
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    const cr = cross(sub(b, a), sub(c, a));
    area += Math.hypot(...cr) / 2;
    for (const [u, v] of [[ia, ib], [ib, ic], [ic, ia]] as const) {
      // Corners at the same place count as one, so a box made of separate faces still closes.
      const key = [pkey(P(u)), pkey(P(v))].sort().join("|");
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  return { vertices: m.positions.length / 3, triangles: m.index.length / 3, min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]], volume: Math.abs(volume) < 1e-12 ? 0 : volume, area, watertight: [...edges.values()].every((n) => n === 2) };
}

/** @returns A key for a point rounded to a micrometre. */
const pkey = (p: V3): string => p.map((v) => Math.round(v * 1e6)).join(",");
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * Reads one named number from the measurements.
 *
 * @param r - The measurements.  @param metric - See {@link MeasureCheck.metric}.
 * @returns The number, or undefined for an unknown name.
 */
export function metricOf(r: Measurements, metric: string): number | undefined {
  const axis = (s: string) => ({ x: 0, y: 1, z: 2 } as Record<string, number>)[s];
  const [group, sub2] = metric.split(".");
  if (group === "size" && sub2 && axis(sub2) !== undefined) return r.size[axis(sub2)!];
  if (group === "min" && sub2 && axis(sub2) !== undefined) return r.min[axis(sub2)!];
  if (group === "max" && sub2 && axis(sub2) !== undefined) return r.max[axis(sub2)!];
  if (metric === "triangles" || metric === "vertices" || metric === "volume" || metric === "area") return r[metric];
  if (metric === "watertight") return r.watertight ? 1 : 0;
  return undefined;
}

/**
 * Runs JSON checks on the measurements.
 *
 * @param r - The measurements.  @param checks - The checks.
 * @returns One line per check with its value and whether it passed.
 */
export function runChecks(r: Measurements, checks: MeasureCheck[]): Array<{ name: string; value: number | null; ok: boolean; why: string }> {
  return checks.slice(0, 50).map((c, i) => {
    const name = c.name || `${c.metric}#${i + 1}`;
    const v = typeof c.metric === "string" ? metricOf(r, c.metric) : undefined;
    if (v === undefined) return { name, value: null, ok: false, why: `unknown metric "${String(c.metric)}"` };
    const why: string[] = [];
    if (typeof c.min === "number" && v < c.min) why.push(`below ${c.min}`);
    if (typeof c.max === "number" && v > c.max) why.push(`above ${c.max}`);
    if (typeof c.equals === "number") {
      const tol = typeof c.tol === "number" ? c.tol : Math.max(0.001, Math.abs(c.equals) * 0.01);
      if (Math.abs(v - c.equals) > tol) why.push(`not ${c.equals} (±${tol})`);
    }
    if (c.min === undefined && c.max === undefined && c.equals === undefined) why.push("the check has no min, max or equals");
    return { name, value: Math.round(v * 1e5) / 1e5, ok: why.length === 0, why: why.join(", ") };
  });
}

/** One view's camera: the direction the camera looks from (a unit-ish vector) and the up vector. */
const CAMERAS: Record<(typeof SHEET_VIEWS)[number], { eye: V3; up: V3 }> = {
  front: { eye: [0, 0, 1], up: [0, 1, 0] },
  side: { eye: [1, 0, 0], up: [0, 1, 0] },
  top: { eye: [0, 1, 0], up: [0, 0, -1] },
  iso: { eye: [1, 0.8, 1], up: [0, 1, 0] },
};

/**
 * Renders the fixed views into one RGB image (2 x 2, each view `cell` pixels square): orthographic, flat shaded, same
 * scale in every view so sizes can be compared by eye, a ground line at the model's lowest point.
 *
 * @param m - The mesh.  @param cell - Pixels per view side (32-512).
 * @returns The image's size and its RGB bytes.
 */
export function renderSheet(m: CodeMesh, cell = 256): { width: number; height: number; rgb: Uint8Array } {
  const c = Math.min(512, Math.max(32, Math.round(cell))), w = c * 2, rgb = new Uint8Array(w * w * 3).fill(238);
  const me = measureMesh(m), mid: V3 = [(me.min[0] + me.max[0]) / 2, (me.min[1] + me.max[1]) / 2, (me.min[2] + me.max[2]) / 2];
  const radius = Math.max(1e-6, Math.hypot(...me.size) / 2);
  SHEET_VIEWS.forEach((view, vi) => {
    const { eye, up } = CAMERAS[view], el = Math.hypot(...eye), f: V3 = [eye[0] / el, eye[1] / el, eye[2] / el];
    const right = norm(cross(up, f)), upv = cross(f, right), ox = (vi % 2) * c, oy = Math.floor(vi / 2) * c;
    const depth = new Float32Array(c * c).fill(-Infinity), s = (c * 0.46) / radius;
    const proj = (p: V3): V3 => { const d = sub(p, mid); return [c / 2 + dot(d, right) * s, c / 2 - dot(d, upv) * s, dot(d, f)]; };
    const light = norm([0.4, 0.8, 0.6]);
    for (let t = 0; t < m.index.length; t += 3) {
      const a = [m.index[t]!, m.index[t + 1]!, m.index[t + 2]!].map((i) => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!] as V3) as [V3, V3, V3];
      const n = norm(cross(sub(a[1], a[0]), sub(a[2], a[0])));
      if (dot(n, f) <= 0) continue; // faces turned away
      // The light follows the camera's frame so top and side views are lit the same way.
      const k = Math.max(0, dot(n, norm([f[0] * 0.6 + light[0] * 0.5, f[1] * 0.6 + light[1] * 0.5, f[2] * 0.6 + light[2] * 0.5])));
      const shade = Math.round(60 + 170 * k);
      const [p0, p1, p2] = [proj(a[0]), proj(a[1]), proj(a[2])];
      const x0 = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0]))), x1 = Math.min(c - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])));
      const y0 = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1]))), y1 = Math.min(c - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])));
      const area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
      if (Math.abs(area) < 1e-9) continue;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const w0 = ((p1[0] - px) * (p2[1] - py) - (p2[0] - px) * (p1[1] - py)) / area;
        const w1 = ((p2[0] - px) * (p0[1] - py) - (p0[0] - px) * (p2[1] - py)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
        const z = w0 * p0[2] + w1 * p1[2] + w2 * p2[2], di = y * c + x;
        if (z <= depth[di]!) continue;
        depth[di] = z;
        const o = ((oy + y) * w + ox + x) * 3;
        rgb[o] = shade; rgb[o + 1] = Math.min(255, shade + 8); rgb[o + 2] = Math.min(255, shade + 20);
      }
    }
    // A thin frame so the four views can be told apart.
    for (let i = 0; i < c; i++) for (const [x, y] of [[i, 0], [i, c - 1], [0, i], [c - 1, i]] as const) { const o = ((oy + y) * w + ox + x) * 3; rgb[o] = rgb[o + 1] = rgb[o + 2] = 150; }
  });
  return { width: w, height: w, rgb };
}

const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/**
 * Encodes RGB bytes as a PNG.
 *
 * @param width - Pixels.  @param height - Pixels.  @param rgb - 3 bytes per pixel.
 */
export function encodePng(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) { raw[y * (width * 3 + 1)] = 0; Buffer.from(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3).copy(raw, y * (width * 3 + 1) + 1); }
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]), crc = Buffer.alloc(4);
    crc.writeUInt32BE(zcrc(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}

/**
 * Exports a mesh as a binary glTF (flat normals, one primitive, no material, so any viewer and the 3D editor open it).
 *
 * @param m - The mesh.  @param name - The node's name.
 */
export function exportGlb(m: CodeMesh, name = "model"): Uint8Array {
  const tris = m.index.length / 3, pos = new Float32Array(tris * 9), nrm = new Float32Array(tris * 9);
  for (let t = 0; t < tris; t++) {
    const a = [0, 1, 2].map((k) => { const i = m.index[t * 3 + k]!; return [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!] as V3; }) as [V3, V3, V3];
    const n = norm(cross(sub(a[1], a[0]), sub(a[2], a[0])));
    for (let k = 0; k < 3; k++) { pos.set(a[k]!, t * 9 + k * 3); nrm.set(n, t * 9 + k * 3); }
  }
  const me = measureMesh(m), bin = new Uint8Array(pos.byteLength + nrm.byteLength);
  bin.set(new Uint8Array(pos.buffer), 0); bin.set(new Uint8Array(nrm.buffer), pos.byteLength);
  const json = JSON.stringify({
    asset: { version: "2.0", generator: "KesherAI model_code" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name, mesh: 0 }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, mode: 4 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: tris * 3, type: "VEC3", min: me.min, max: me.max }, { bufferView: 1, componentType: 5126, count: tris * 3, type: "VEC3" }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength, target: 34962 }, { buffer: 0, byteOffset: pos.byteLength, byteLength: nrm.byteLength, target: 34962 }],
    buffers: [{ byteLength: bin.length }],
  });
  const jsonBytes = Buffer.from(json + " ".repeat((4 - (json.length % 4)) % 4)), total = 12 + 8 + jsonBytes.length + 8 + bin.length;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonBytes.length, 12); out.writeUInt32LE(0x4e4f534a, 16); jsonBytes.copy(out, 20);
  const o = 20 + jsonBytes.length;
  out.writeUInt32LE(bin.length, o); out.writeUInt32LE(0x004e4942, o + 4); Buffer.from(bin).copy(out, o + 8);
  return new Uint8Array(out);
}

/** @param m - The mesh.  @returns Wavefront OBJ text. */
export function exportObj(m: CodeMesh, name = "model"): string {
  const lines = [`o ${name.replace(/\s+/g, "_")}`];
  for (let i = 0; i < m.positions.length; i += 3) lines.push(`v ${m.positions[i]} ${m.positions[i + 1]} ${m.positions[i + 2]}`);
  for (let t = 0; t < m.index.length; t += 3) lines.push(`f ${m.index[t]! + 1} ${m.index[t + 1]! + 1} ${m.index[t + 2]! + 1}`);
  return lines.join("\n") + "\n";
}

/** @param m - The mesh.  @returns A binary STL. */
export function exportStl(m: CodeMesh): Uint8Array {
  const tris = m.index.length / 3, out = Buffer.alloc(84 + tris * 50);
  out.write("KesherAI model_code", 0, "ascii"); out.writeUInt32LE(tris, 80);
  for (let t = 0; t < tris; t++) {
    const a = [0, 1, 2].map((k) => { const i = m.index[t * 3 + k]!; return [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!] as V3; }) as [V3, V3, V3];
    const n = norm(cross(sub(a[1], a[0]), sub(a[2], a[0]))), o = 84 + t * 50;
    [...n, ...a[0], ...a[1], ...a[2]].forEach((v, k) => out.writeFloatLE(v, o + k * 4));
  }
  return new Uint8Array(out);
}
