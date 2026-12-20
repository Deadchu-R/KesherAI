/**
 * 3D modelling as code (Roee, 20.12): the agent writes a small `build(api)` function that returns a mesh, KesherAI
 * renders fixed views into one sheet (PNG), runs JSON measurement checks, and the agent critiques and iterates until
 * the checks pass. The result exports to GLB / OBJ / STL and opens in the 3D editor (which makes the UVs with xatlas).
 *
 * The runtime is plain JavaScript in a `node:vm` sandbox with a software rasteriser: nothing to install, no GPU, a few
 * milliseconds per round. GeoMeshy (Python "meshcraft") is the optional heavier runtime, installed on first use only
 * (see `ensureGeoMeshy`).
 */
import { createContext, runInContext } from "node:vm";
import { deflateSync } from "node:zlib";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** A triangle mesh: flat xyz positions and triangle indices (y is up). */
export interface Mesh {
  positions: number[];
  indices: number[];
}

/** One measurement check: `metric` must lie within `min`..`max` (either may be left out). */
export interface Check {
  name?: string;
  metric: "width" | "height" | "depth" | "volume" | "triangles";
  min?: number;
  max?: number;
}

/** The numbers measured from a mesh, and each check's verdict. */
export interface Measurement {
  width: number;
  height: number;
  depth: number;
  volume: number;
  triangles: number;
  results: { name: string; metric: Check["metric"]; value: number; ok: boolean }[];
  ok: boolean;
}

/** The most triangles one model may have (keeps a loop round fast and the sheet readable). */
export const MAX_TRIANGLES = 200_000;

/** @param segments - Requested ring size. @returns A safe integer between 3 and 64. */
function seg(segments: unknown): number {
  const n = Math.round(Number(segments));
  return Number.isFinite(n) ? Math.min(64, Math.max(3, n)) : 16;
}

/** @param v - Any value. @returns A finite number, 1 when it is not one. */
function num(v: unknown, d = 1): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/**
 * The helpers a model's code can call: `box`, `cylinder`, `sphere`, `move`, `scale`, `merge`.
 *
 * @returns The `api` object passed to `build`.
 */
export function modelApi(): Record<string, (...a: never[]) => Mesh> {
  const box = (w: number, h: number, d: number): Mesh => {
    const x = num(w) / 2, y = num(h) / 2, z = num(d) / 2;
    const positions = [-x, -y, -z, x, -y, -z, x, y, -z, -x, y, -z, -x, -y, z, x, -y, z, x, y, z, -x, y, z];
    const indices = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5, 3, 7, 6, 3, 6, 2, 0, 1, 5, 0, 5, 4];
    return { positions, indices };
  };
  const cylinder = (r: number, h: number, segments?: number): Mesh => {
    const n = seg(segments), R = num(r), H = num(h) / 2;
    const p: number[] = [];
    const i: number[] = [];
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      p.push(Math.cos(a) * R, -H, Math.sin(a) * R, Math.cos(a) * R, H, Math.sin(a) * R);
    }
    p.push(0, -H, 0, 0, H, 0);
    const lo = n * 2, hi = n * 2 + 1;
    for (let k = 0; k < n; k++) {
      const a = k * 2, b = ((k + 1) % n) * 2;
      i.push(a, a + 1, b + 1, a, b + 1, b, lo, b, a, hi, a + 1, b + 1);
    }
    return { positions: p, indices: i };
  };
  const sphere = (r: number, segments?: number): Mesh => {
    const n = seg(segments), R = num(r), rows = Math.max(2, Math.floor(n / 2));
    const p: number[] = [0, R, 0];
    const i: number[] = [];
    for (let a = 1; a < rows; a++) {
      const t = (a / rows) * Math.PI;
      for (let k = 0; k < n; k++) {
        const s = (k / n) * Math.PI * 2;
        p.push(Math.sin(t) * Math.cos(s) * R, Math.cos(t) * R, Math.sin(t) * Math.sin(s) * R);
      }
    }
    p.push(0, -R, 0);
    const bottom = p.length / 3 - 1;
    for (let k = 0; k < n; k++) i.push(0, 1 + ((k + 1) % n), 1 + k);
    for (let a = 0; a < rows - 2; a++) {
      for (let k = 0; k < n; k++) {
        const c = 1 + a * n + k, d = 1 + a * n + ((k + 1) % n);
        i.push(c, d, c + n, d, d + n, c + n);
      }
    }
    const last = 1 + (rows - 2) * n;
    for (let k = 0; k < n; k++) i.push(bottom, last + k, last + ((k + 1) % n));
    return { positions: p, indices: i };
  };
  const move = (m: Mesh, x: number, y: number, z: number): Mesh => ({
    positions: m.positions.map((v, k) => v + num([x, y, z][k % 3], 0)),
    indices: [...m.indices],
  });
  const scale = (m: Mesh, x: number, y?: number, z?: number): Mesh => {
    const f = [num(x), num(y ?? x), num(z ?? x)];
    return { positions: m.positions.map((v, k) => v * (f[k % 3] ?? 1)), indices: [...m.indices] };
  };
  const merge = (...ms: Mesh[]): Mesh => {
    const out: Mesh = { positions: [], indices: [] };
    for (const m of ms) {
      const base = out.positions.length / 3;
      for (const v of m.positions) out.positions.push(v);
      for (const k of m.indices) out.indices.push(k + base);
    }
    return out;
  };
  return { box, cylinder, sphere, move, scale, merge } as never;
}

/**
 * Runs the model's code (`function build(api) { ... return mesh }`) in an empty sandbox with a time limit.
 *
 * @param code - JavaScript source defining `build`.
 * @returns The checked mesh. Throws a short message when the code fails or returns something that is not a mesh.
 */
export function buildMesh(code: string): Mesh {
  const ctx = createContext({ api: modelApi(), Math }, { codeGeneration: { strings: false, wasm: false } });
  const out = runInContext(`${code}\n;typeof build === "function" ? build(api) : undefined`, ctx, { timeout: 2000 }) as Mesh | undefined;
  if (!out || !Array.isArray(out.positions) || !Array.isArray(out.indices)) throw new Error("build(api) must return a mesh (use api.merge / api.box ...)");
  const positions = Array.from(out.positions, Number);
  const indices = Array.from(out.indices, Number);
  const vc = positions.length / 3;
  if (!positions.length || positions.length % 3 || indices.length % 3 || positions.some((v) => !Number.isFinite(v))) throw new Error("the mesh has bad positions");
  if (indices.length / 3 > MAX_TRIANGLES) throw new Error(`too many triangles (max ${MAX_TRIANGLES})`);
  if (indices.some((k) => !Number.isInteger(k) || k < 0 || k >= vc)) throw new Error("the mesh has an index outside its points");
  return { positions, indices };
}

/** @param m - A mesh. @returns Its min and max corner. */
function bounds(m: Mesh): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < m.positions.length; k++) {
    const a = k % 3, v = m.positions[k] as number;
    if (v < (min[a] as number)) min[a] = v;
    if (v > (max[a] as number)) max[a] = v;
  }
  return { min, max };
}

/**
 * Measures a mesh (size, volume, triangle count) and runs the checks.
 *
 * @param m - The mesh.
 * @param checks - The JSON checks; each metric must fall in its range.
 * @returns The numbers and each check's result.
 */
export function measure(m: Mesh, checks: Check[] = []): Measurement {
  const { min, max } = bounds(m);
  let vol = 0;
  const P = m.positions;
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = (m.indices[t] as number) * 3, b = (m.indices[t + 1] as number) * 3, c = (m.indices[t + 2] as number) * 3;
    vol += ((P[a] as number) * ((P[b + 1] as number) * (P[c + 2] as number) - (P[b + 2] as number) * (P[c + 1] as number)) -
      (P[a + 1] as number) * ((P[b] as number) * (P[c + 2] as number) - (P[b + 2] as number) * (P[c] as number)) +
      (P[a + 2] as number) * ((P[b] as number) * (P[c + 1] as number) - (P[b + 1] as number) * (P[c] as number))) / 6;
  }
  const r = (n: number): number => Math.round(n * 1e4) / 1e4;
  const got = { width: r((max[0] as number) - (min[0] as number)), height: r((max[1] as number) - (min[1] as number)), depth: r((max[2] as number) - (min[2] as number)), volume: r(Math.abs(vol)), triangles: m.indices.length / 3 };
  const results = checks.map((c, i) => {
    const value = got[c.metric] ?? NaN;
    const ok = Number.isFinite(value) && (c.min === undefined || value >= c.min) && (c.max === undefined || value <= c.max);
    return { name: c.name ?? `${c.metric}#${i + 1}`, metric: c.metric, value, ok };
  });
  return { ...got, results, ok: results.every((x) => x.ok) };
}

/** The fixed views of the render sheet, in order (2x2). `dir` is the way the camera looks from. */
export const VIEWS = [
  { id: "front", right: [1, 0, 0], up: [0, 1, 0], dir: [0, 0, 1] },
  { id: "side", right: [0, 0, -1], up: [0, 1, 0], dir: [1, 0, 0] },
  { id: "top", right: [1, 0, 0], up: [0, 0, -1], dir: [0, 1, 0] },
  { id: "iso", right: [0.7071, 0, -0.7071], up: [-0.4082, 0.8165, -0.4082], dir: [0.5774, 0.5774, 0.5774] },
] as const;

/** The size in pixels of one view in the sheet. */
export const VIEW_PX = 160;

const dot = (a: readonly number[], b: readonly number[]): number => (a[0] as number) * (b[0] as number) + (a[1] as number) * (b[1] as number) + (a[2] as number) * (b[2] as number);

/**
 * Renders the four fixed views (flat shading, one z-buffer each) into one RGB buffer, 2x2.
 *
 * @param m - The mesh.
 * @returns Width, height and RGB bytes of the sheet.
 */
export function renderSheet(m: Mesh): { width: number; height: number; rgb: Uint8Array } {
  const W = VIEW_PX * 2;
  const rgb = new Uint8Array(W * W * 3).fill(238);
  const { min, max } = bounds(m);
  const ctr = [0, 1, 2].map((a) => ((min[a] as number) + (max[a] as number)) / 2);
  const radius = Math.max(1e-6, Math.hypot((max[0] as number) - (min[0] as number), (max[1] as number) - (min[1] as number), (max[2] as number) - (min[2] as number)) / 2);
  const light = [0.3, 0.8, 0.5];
  VIEWS.forEach((v, vi) => {
    const ox = (vi % 2) * VIEW_PX, oy = Math.floor(vi / 2) * VIEW_PX;
    const z = new Float32Array(VIEW_PX * VIEW_PX).fill(-Infinity);
    const sc = (VIEW_PX / 2 - 6) / radius;
    const pts: number[][] = [];
    for (let k = 0; k < m.positions.length; k += 3) {
      const d = [(m.positions[k] as number) - (ctr[0] as number), (m.positions[k + 1] as number) - (ctr[1] as number), (m.positions[k + 2] as number) - (ctr[2] as number)];
      pts.push([VIEW_PX / 2 + dot(d, v.right) * sc, VIEW_PX / 2 - dot(d, v.up) * sc, dot(d, v.dir)]);
    }
    for (let t = 0; t < m.indices.length; t += 3) {
      const A = pts[m.indices[t] as number] as number[], B = pts[m.indices[t + 1] as number] as number[], C = pts[m.indices[t + 2] as number] as number[];
      const a = (m.indices[t] as number) * 3, b = (m.indices[t + 1] as number) * 3, c = (m.indices[t + 2] as number) * 3;
      const e1 = [0, 1, 2].map((i) => (m.positions[b + i] as number) - (m.positions[a + i] as number));
      const e2 = [0, 1, 2].map((i) => (m.positions[c + i] as number) - (m.positions[a + i] as number));
      let n = [(e1[1] as number) * (e2[2] as number) - (e1[2] as number) * (e2[1] as number), (e1[2] as number) * (e2[0] as number) - (e1[0] as number) * (e2[2] as number), (e1[0] as number) * (e2[1] as number) - (e1[1] as number) * (e2[0] as number)];
      const len = Math.hypot(n[0] as number, n[1] as number, n[2] as number) || 1;
      n = n.map((x) => x / len);
      const shade = Math.round(70 + 150 * Math.max(0, Math.abs(dot(n, light))));
      const x0 = Math.max(0, Math.floor(Math.min(A[0] as number, B[0] as number, C[0] as number))), x1 = Math.min(VIEW_PX - 1, Math.ceil(Math.max(A[0] as number, B[0] as number, C[0] as number)));
      const y0 = Math.max(0, Math.floor(Math.min(A[1] as number, B[1] as number, C[1] as number))), y1 = Math.min(VIEW_PX - 1, Math.ceil(Math.max(A[1] as number, B[1] as number, C[1] as number)));
      const den = ((B[1] as number) - (C[1] as number)) * ((A[0] as number) - (C[0] as number)) + ((C[0] as number) - (B[0] as number)) * ((A[1] as number) - (C[1] as number));
      if (Math.abs(den) < 1e-9) continue;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5, py = y + 0.5;
          const w0 = (((B[1] as number) - (C[1] as number)) * (px - (C[0] as number)) + ((C[0] as number) - (B[0] as number)) * (py - (C[1] as number))) / den;
          const w1 = (((C[1] as number) - (A[1] as number)) * (px - (C[0] as number)) + ((A[0] as number) - (C[0] as number)) * (py - (C[1] as number))) / den;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const depth = w0 * (A[2] as number) + w1 * (B[2] as number) + w2 * (C[2] as number);
          if (depth <= (z[y * VIEW_PX + x] as number)) continue;
          z[y * VIEW_PX + x] = depth;
          const o = ((oy + y) * W + ox + x) * 3;
          rgb[o] = shade; rgb[o + 1] = Math.min(255, shade + 8); rgb[o + 2] = Math.min(255, shade + 24);
        }
      }
    }
    // A thin frame between the views.
    for (let i = 0; i < VIEW_PX; i++) for (const [x, y] of [[ox + i, oy], [ox, oy + i]] as const) { const o = (y * W + x) * 3; rgb[o] = rgb[o + 1] = rgb[o + 2] = 190; }
  });
  return { width: W, height: W, rgb };
}

const CRC = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t.push(c >>> 0); }
  return t;
})();

/** @param b - Bytes. @returns The CRC-32 PNG uses. */
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = (CRC[(c ^ x) & 255] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Encodes RGB bytes as a PNG (no dependencies).
 *
 * @param width - Pixels across.
 * @param height - Pixels down.
 * @param rgb - 3 bytes per pixel.
 * @returns The PNG file.
 */
export function encodePng(width: number, height: number, rgb: Uint8Array): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3).copy(raw, y * (width * 3 + 1) + 1);
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** @param m - A mesh. @returns A binary glTF (GLB) with one triangle primitive. */
export function toGlb(m: Mesh): Buffer {
  const pos = Buffer.alloc(m.positions.length * 4);
  m.positions.forEach((v, i) => pos.writeFloatLE(v, i * 4));
  const idx = Buffer.alloc(m.indices.length * 4);
  m.indices.forEach((v, i) => idx.writeUInt32LE(v, i * 4));
  const { min, max } = bounds(m);
  const json = {
    asset: { version: "2.0", generator: "KesherAI model-code" },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: pos.length + idx.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.length, target: 34962 }, { buffer: 0, byteOffset: pos.length, byteLength: idx.length, target: 34963 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: m.positions.length / 3, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5125, count: m.indices.length, type: "SCALAR" },
    ],
  };
  let j = Buffer.from(JSON.stringify(json), "utf8");
  j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 0x20)]);
  const body = Buffer.concat([pos, idx]);
  const head = Buffer.alloc(12);
  head.write("glTF", 0, "ascii"); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + j.length + 8 + body.length, 8);
  const h1 = Buffer.alloc(8); h1.writeUInt32LE(j.length, 0); h1.write("JSON", 4, "ascii");
  const h2 = Buffer.alloc(8); h2.writeUInt32LE(body.length, 0); h2.write("BIN\0", 4, "ascii");
  return Buffer.concat([head, h1, j, h2, body]);
}

/** @param m - A mesh. @returns Wavefront OBJ text. */
export function toObj(m: Mesh): string {
  const lines: string[] = ["# KesherAI model-code"];
  for (let k = 0; k < m.positions.length; k += 3) lines.push(`v ${m.positions[k]} ${m.positions[k + 1]} ${m.positions[k + 2]}`);
  for (let t = 0; t < m.indices.length; t += 3) lines.push(`f ${(m.indices[t] as number) + 1} ${(m.indices[t + 1] as number) + 1} ${(m.indices[t + 2] as number) + 1}`);
  return lines.join("\n") + "\n";
}

/** @param m - A mesh. @returns A binary STL. */
export function toStl(m: Mesh): Buffer {
  const n = m.indices.length / 3;
  const out = Buffer.alloc(84 + n * 50);
  out.write("KesherAI model-code", 0, "ascii");
  out.writeUInt32LE(n, 80);
  let o = 84;
  for (let t = 0; t < n; t++) {
    o += 12; // The normal stays zero: readers recompute it.
    for (let c = 0; c < 3; c++) for (let a = 0; a < 3; a++) { out.writeFloatLE(m.positions[(m.indices[t * 3 + c] as number) * 3 + a] as number, o); o += 4; }
    o += 2;
  }
  return out;
}

/** What one round of the loop gives the agent to critique. */
export interface RoundResult {
  round: number;
  code: string;
  /** Set when the code failed to build; the other fields are then missing. */
  error?: string;
  measurement?: Measurement;
  /** The render sheet as a PNG. */
  sheet?: Buffer;
  mesh?: Mesh;
}

/**
 * The agent loop: ask the agent for code (it sees the previous round: error, measurements, render sheet), build,
 * render, measure; stop when every check passes or after `maxRounds`.
 *
 * @param opts.propose - The agent: returns the next code, or undefined to stop.
 * @param opts.checks - The measurement checks.
 * @param opts.maxRounds - At most this many rounds (default 6, at most 12).
 * @param opts.onRound - Called after each round (the live "agent actions" view and the phone's render sheet).
 * @returns Every round; the last one is the answer.
 */
export async function runModelLoop(opts: {
  propose: (prev: RoundResult | undefined) => Promise<string | undefined>;
  checks?: Check[];
  maxRounds?: number;
  onRound?: (r: RoundResult) => void;
}): Promise<RoundResult[]> {
  const rounds: RoundResult[] = [];
  const max = Math.min(12, Math.max(1, Math.round(opts.maxRounds ?? 6)));
  for (let i = 1; i <= max; i++) {
    const code = await opts.propose(rounds[rounds.length - 1]);
    if (code === undefined) break;
    let r: RoundResult;
    try {
      const mesh = buildMesh(code);
      const sheet = renderSheet(mesh);
      r = { round: i, code, mesh, measurement: measure(mesh, opts.checks), sheet: encodePng(sheet.width, sheet.height, sheet.rgb) };
    } catch (e) {
      r = { round: i, code, error: e instanceof Error ? e.message : String(e) };
    }
    rounds.push(r);
    opts.onRound?.(r);
    if (r.measurement?.ok) break;
  }
  return rounds;
}

/**
 * Writes a round's files (GLB, OBJ, STL, sheet PNG, measurements) into a folder.
 *
 * @param dir - The folder (made when missing).
 * @param name - File name without extension (letters, digits, dash, underscore).
 * @param r - A round that built.
 * @returns The files written.
 */
export async function exportRound(dir: string, name: string, r: RoundResult): Promise<string[]> {
  if (!r.mesh || !r.sheet) throw new Error("this round did not build a model");
  const base = name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60) || "model";
  await mkdir(dir, { recursive: true });
  const files: [string, Buffer | string][] = [[`${base}.glb`, toGlb(r.mesh)], [`${base}.obj`, toObj(r.mesh)], [`${base}.stl`, toStl(r.mesh)], [`${base}-sheet.png`, r.sheet], [`${base}-measure.json`, JSON.stringify(r.measurement, null, 2)]];
  for (const [f, data] of files) await writeFile(join(dir, f), data);
  return files.map(([f]) => join(dir, f));
}

/** GeoMeshy, the optional Python runtime: the pinned release and where it lives. Never installed at app start. */
export const GEOMESHY = { repo: "https://github.com/LucasLuchetta/GeoMeshy", package: "meshcraft", version: "0.1.0", requires: ["numpy", "pillow"] } as const;

/**
 * Installs GeoMeshy into its own virtual environment the first time it is asked for (and only then). Refuses while a
 * game runs (the install and the renders use the processor). Does nothing when it is already there.
 *
 * @param opts.dir - The tool's folder (under the app's data).
 * @param opts.gameActive - Whether a game is running now.
 * @param opts.run - Runs one command (`python -m venv`, `pip install`); the caller decides how (and asks the user first).
 * @returns `installed` (did the work now), `ready` (was there), or `blocked` (a game runs).
 */
export async function ensureGeoMeshy(opts: { dir: string; gameActive: boolean; run: (cmd: string, args: string[]) => Promise<void> }): Promise<"installed" | "ready" | "blocked"> {
  const marker = join(opts.dir, `geomeshy-${GEOMESHY.version}.ok`);
  if (existsSync(marker)) return "ready";
  if (opts.gameActive) return "blocked";
  await mkdir(opts.dir, { recursive: true });
  const venv = join(opts.dir, "venv");
  await opts.run("python", ["-m", "venv", venv]);
  const py = join(venv, process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python");
  await opts.run(py, ["-m", "pip", "install", "--no-input", ...GEOMESHY.requires, `git+${GEOMESHY.repo}@v${GEOMESHY.version}`]);
  await writeFile(marker, "ok\n");
  return "installed";
}
