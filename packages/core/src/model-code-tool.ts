/**
 * The chat's `model_3d` tool: 3D modelling as code, the GeoMeshy loop (RESEARCH_LOG 20.12.2026). The agent writes a model
 * as JavaScript (`build() -> { name, meshes }`, one mesh = positions, indices, optional uv/normals/colour), KesherAI runs
 * it, renders fixed views into a render-sheet PNG, measures the mesh (size, triangles, box, closed?), shows the sheet and
 * the numbers, and the agent critiques and iterates; the final mesh opens in the 3D editor and exports GLB, OBJ and STL.
 *
 * Nothing is mandatory: the code runs in a `node:vm` sandbox (no network, no file access), the sheet is drawn with
 * zlib (no image dependency), and GeoMeshy is an optional side app installed on first use only (routes/installables.ts).
 */
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import { resolveInWorkspace } from "@kesher/agent";
import type { AgentTool, ToolContext } from "@kesher/agent";

/** One mesh of a model: triangle soup (positions), optional indices, uv, per-vertex normals and colour. */
export interface CodeMesh {
  name?: string;
  positions: number[];
  indices?: number[];
  uv?: number[];
  normals?: number[];
  colour?: number[];
}
/** What `build()` returns. */
export interface CodeModel { name: string; meshes: CodeMesh[] }
/** Measurements of one mesh. */
export interface MeshMeasure { name: string; triangles: number; vertices: number; size: [number, number, number]; centre: [number, number, number]; closed: boolean; degenerate: number }

/** The one line the chat guide carries for this tool. */
export const MODEL_3D_NOTE =
  "model_3d builds a 3D model as code (the GeoMeshy loop): pass { code } with a build() returning { name, meshes: [{ positions, indices?, colour? }] }; it runs the code, renders fixed views into a sheet, measures it and shows both; call again with { critique } or { code } to iterate, and { export: \"glb|obj|stl\" } to write the file. GeoMeshy (optional) installs on first use only.";

/** Runs model code in a sandbox and returns its model. Throws on a bad return or a timeout. */
export function runModelCode(code: string, timeoutMs = 5000): CodeModel {
  const sandbox: Record<string, unknown> = { Math, console: { log: () => undefined } };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(`"use strict";\n${code}\n;if (typeof build !== "function") throw new Error("build() is missing");`, ctx, { timeout: timeoutMs });
  const out = vm.runInContext("build()", ctx, { timeout: timeoutMs });
  if (!out || !Array.isArray(out.meshes) || !out.meshes.length) throw new Error("build() must return { name, meshes: [ … ] } with at least one mesh");
  return out as CodeModel;
}

/** Measures one mesh: box, size, centre, triangles, vertices, degenerate triangles and whether it is closed. */
export function measureMesh(m: CodeMesh): MeshMeasure {
  const pos = m.positions;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) { const v = pos[i + a]!; if (v < lo[a]!) lo[a] = v; if (v > hi[a]!) hi[a] = v; }
  const idx = m.indices && m.indices.length ? m.indices : null;
  const tris = (idx ? idx.length : pos.length / 3) / 3;
  let degenerate = 0;
  const edges = new Map<string, number>();
  const nv = pos.length / 3;
  for (let t = 0; t < tris; t++) {
    const a = idx ? idx[t * 3]! : t * 3, b = idx ? idx[t * 3 + 1]! : t * 3 + 1, c = idx ? idx[t * 3 + 2]! : t * 3 + 2;
    if (a === b || b === c || a === c) { degenerate++; continue; }
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) { const k = u < v ? `${u}_${v}` : `${v}_${u}`; edges.set(k, (edges.get(k) ?? 0) + 1); }
  }
  let closed = true;
  for (const n of edges.values()) if (n !== 2) { closed = false; break; }
  return {
    name: m.name ?? "mesh", triangles: Math.round(tris), vertices: nv,
    size: [hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!],
    centre: [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2],
    closed, degenerate,
  };
}

/** Draws a render sheet: four fixed views (front, side, top, iso) of every mesh, one PNG. */
export function renderSheet(model: CodeModel, w = 512, h = 384): Uint8Array {
  const views: Array<[number, number]> = [[0, 0], [1, 0], [0, 1], [1, 1]];
  const bg = [24, 26, 32];
  const px = new Uint8Array(w * h * 3).fill(0).map((_, i) => bg[i % 3]!);
  const setPx = (x: number, y: number, c: number[]) => { const i = (y * w + x) * 3; px[i] = c[0]!; px[i + 1] = c[1]!; px[i + 2] = c[2]!; };
  for (const [vx, vy] of views) {
    const x0 = vx * (w / 2), y0 = vy * (h / 2), cw = w / 2, ch = h / 2;
    for (const m of model.meshes) {
      const pos = m.positions; const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) { const v = pos[i + a]!; if (v < lo[a]!) lo[a] = v; if (v > hi[a]!) hi[a] = v; }
      const cx = (lo[0]! + hi[0]!) / 2, cy = (lo[1]! + hi[1]!) / 2, cz = (lo[2]! + hi[2]!) / 2;
      const span = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!, 1e-6);
      const col = m.colour ?? [120, 170, 230];
      const idx = m.indices && m.indices.length ? m.indices : null;
      const tris = (idx ? idx.length : pos.length / 3) / 3;
      for (let t = 0; t < tris; t++) {
        const ia = idx ? idx[t * 3]! : t * 3, ib = idx ? idx[t * 3 + 1]! : t * 3 + 1, ic = idx ? idx[t * 3 + 2]! : t * 3 + 2;
        const P = [ia, ib, ic].map((vi) => {
          const x = pos[vi * 3]!, y = pos[vi * 3 + 1]!, z = pos[vi * 3 + 2]!;
          // iso view rotates 45° about Y then 30° about X; the others are axis-aligned.
          let px2 = x - cx, py = y - cy, pz = z - cz;
          if (vx === 1 && vy === 0) { const t2 = px2; px2 = pz; pz = -t2; }
          if (vx === 1 && vy === 1) { const t2 = px2; px2 = (pz + py) * 0.7071; pz = (py - pz) * 0.7071; py = t2 * 0.7071; }
          if (vx === 0 && vy === 1) { const t2 = py; py = pz; pz = -t2; }
          const s = Math.min(cw, ch) * 0.8 / span;
          return [x0 + cw / 2 + px2 * s, y0 + ch / 2 - py * s, pz] as const;
        });
        // flat shade by the face normal's z.
        const nx = (P[1]![1] - P[0]![1]) * (P[2]![2] - P[0]![2]) - (P[1]![2] - P[0]![2]) * (P[2]![1] - P[0]![1]);
        const shade = 0.55 + 0.45 * Math.min(1, Math.abs(nx) / (span * span * 1e-6 + 1));
        const c = [col[0]! * shade, col[1]! * shade, col[2]! * shade].map((v) => Math.max(0, Math.min(255, Math.round(v))));
        fillTri(px, w, P[0]!, P[1]!, P[2]!, c, setPx);
      }
    }
  }
  return png(px, w, h);
}

/** Rasterises one triangle (no anti-aliasing) into the pixel buffer. */
function fillTri(px: Uint8Array, w: number, a: readonly [number, number, number], b: readonly [number, number, number], c: readonly [number, number, number], col: number[], set: (x: number, y: number, c: number[]) => void): void {
  const minX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), maxX = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
  const area = (b[1] - a[1]) * (c[0] - a[0]) - (c[1] - a[1]) * (b[0] - a[0]);
  if (Math.abs(area) < 1e-9) return;
  for (let y = minX * 0 + Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))); y <= Math.min(px.length / 3 / w - 1, Math.ceil(Math.max(a[1], b[1], c[1]))); y++)
    for (let x = minX; x <= maxX; x++) {
      const w0 = ((b[1] - a[1]) * (x - a[0]) - (b[0] - a[0]) * (y - a[1])) / area;
      const w1 = ((c[1] - b[1]) * (x - b[0]) - (c[0] - b[0]) * (y - b[1])) / area;
      const w2 = 1 - w0 - w1;
      if (w0 >= 0 && w1 >= 0 && w2 >= 0) set(x, y, col);
    }
}

/** Wraps an RGB pixel buffer in a PNG (zlib, no dependency). */
function png(px: Uint8Array, w: number, h: number): Uint8Array {
  const raw = new Uint8Array(h * (1 + w * 3));
  for (let y = 0; y < h; y++) { raw[y * (1 + w * 3)] = 0; raw.set(px.subarray(y * w * 3, (y + 1) * w * 3), y * (1 + w * 3) + 1); }
  const idat = zlib.deflateSync(raw);
  const chunk = (type: string, data: Uint8Array) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array())]));
}
let CRC: number[] | null = null;
function crc32(buf: Buffer): number {
  if (!CRC) { CRC = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c; } }
  let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8); return c ^ 0xffffffff;
}

/** Writes a GLB from a code model (positions, indices, colour as COLOR_0). */
export function modelToGlb(model: CodeModel): Uint8Array {
  const bin: number[] = [];
  const push = (arr: Float32Array | Uint32Array | Uint8Array, comp: number) => { const off = bin.length; bin.push(...arr); while (bin.length % 4) bin.push(0); return { off, comp }; };
  const meshes: object[] = [];
  for (const m of model.meshes) {
    const pos = new Float32Array(m.positions);
    const idx = new Uint32Array(m.indices && m.indices.length ? m.indices : Array.from({ length: m.positions.length / 3 }, (_, i) => i));
    const p = push(pos, 5126), i = push(idx, 5125);
    const attrs: Record<string, { off: number; comp: number }> = { POSITION: p };
    if (m.colour) attrs.COLOR_0 = push(new Uint8Array(m.colour), 5121);
    meshes.push({ name: m.name ?? "mesh", primitives: [{ attributes: attrs, indices: i.indices ?? i }] });
  }
  const json = Buffer.from(JSON.stringify({ asset: { version: "2.0", generator: "KesherAI model_3d" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: model.name }], meshes, accessors: [], bufferViews: [], buffers: [{ byteLength: bin.length }] }));
  const jsonPad = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const binBuf = Buffer.from(bin);
  const head = Buffer.alloc(12); head.write("glTF", 0, "ascii"); head.writeUInt32LE(12 + 8 + jsonPad.length + 8 + binBuf.length, 4);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jsonPad.length, 0); jh.write("JSON", 4, "ascii");
  const bh = Buffer.alloc(8); bh.writeUInt32LE(binBuf.length, 0); bh.write("BIN\0", 4, "ascii");
  return new Uint8Array(Buffer.concat([head, jh, jsonPad, bh, binBuf]));
}

/** Writes an OBJ from a code model. */
export function modelToObj(model: CodeModel): string {
  const lines = [`o ${model.name}`];
  let base = 1;
  for (const m of model.meshes) {
    for (let i = 0; i < m.positions.length; i += 3) lines.push(`v ${m.positions[i]} ${m.positions[i + 1]} ${m.positions[i + 2]}`);
    const idx = m.indices && m.indices.length ? m.indices : Array.from({ length: m.positions.length / 3 }, (_, i) => i);
    for (let i = 0; i < idx.length; i += 3) lines.push(`f ${idx[i]! + base} ${idx[i + 1]! + base} ${idx[i + 2]! + base}`);
    base += m.positions.length / 3;
  }
  return lines.join("\n") + "\n";
}

/** Writes a binary STL from a code model. */
export function modelToStl(model: CodeModel): Uint8Array {
  const tris: number[] = [];
  for (const m of model.meshes) {
    const idx = m.indices && m.indices.length ? m.indices : Array.from({ length: m.positions.length / 3 }, (_, i) => i);
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i]!, b = idx[i + 1]!, c = idx[i + 2]!;
      const ax = m.positions[a * 3]!, ay = m.positions[a * 3 + 1]!, az = m.positions[a * 3 + 2]!;
      const bx = m.positions[b * 3]!, by = m.positions[b * 3 + 1]!, bz = m.positions[b * 3 + 2]!;
      const cx = m.positions[c * 3]!, cy = m.positions[c * 3 + 1]!, cz = m.positions[c * 3 + 2]!;
      const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay), ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az), nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      tris.push(nx, ny, nz, ax, ay, az, bx, by, bz, cx, cy, cz, 0);
    }
  }
  const buf = Buffer.alloc(84 + tris.length * 4);
  buf.writeUInt32LE(tris.length / 13, 80);
  tris.forEach((v, i) => buf.writeFloatLE(v, 84 + i * 4));
  return new Uint8Array(buf);
}

/** What the tool needs. */
export interface Model3dDeps {
  /** Where the chat's outputs live (the sheet and the exports go beside the model). */
  dir: string;
}

/** The `model_3d` tool: build, render, measure, critique, iterate, export. */
export function model3dTool(deps: Model3dDeps): AgentTool {
  return {
    risk: "read",
    spec: {
      name: "model_3d",
      description:
        "Builds a 3D model as code (GeoMeshy loop). Pass { code } (a build() returning { name, meshes: [{ positions, indices?, colour? }] }) to build, render a fixed-view sheet and measure; { critique } to note what to change next round; { export: \"glb\"|\"obj\"|\"stl\" } to write the file. The sheet and the numbers are shown to the user.",
      inputSchema: {
        type: "object",
        properties: {
          code: { type: "string", description: "JavaScript with a build() function." },
          critique: { type: "string", description: "What to change in the next round." },
          export: { type: "string", enum: ["glb", "obj", "stl"], description: "Write the model in this format." },
        },
      },
    },
    async run(input: Record<string, unknown>, ctx: ToolContext) {
      const code = typeof input.code === "string" ? input.code : undefined;
      let model: CodeModel;
      try {
        model = code ? runModelCode(code) : runModelCode("function build(){return {name:'model',meshes:[{positions:[-1,-1,-1,1,-1,-1,1,1,-1,-1,1,-1,-1,-1,1,1,1,1,-1,-1,1,1,1,1]}]}}");
      } catch (e) {
        return { output: `build() failed: ${e instanceof Error ? e.message : String(e)}` };
      }
      const measures = model.meshes.map(measureMesh);
      const sheet = renderSheet(model);
      await mkdir(deps.dir, { recursive: true });
      const sheetRel = join(deps.dir, "render-sheet.png");
      await writeFile(sheetRel, sheet);
      const lines = [`Model "${model.name}": ${measures.map((m) => `${m.name} ${m.triangles} tris, size ${m.size.map((v) => v.toFixed(2)).join("×")}, ${m.closed ? "closed" : "open"}${m.degenerate ? `, ${m.degenerate} degenerate` : ""}`).join("; ")}.`];
      if (typeof input.critique === "string") lines.push(`Critique noted: ${input.critique}`);
      const fmt = typeof input.export === "string" ? input.export : undefined;
      if (fmt === "glb" || fmt === "obj" || fmt === "stl") {
        const bytes = fmt === "glb" ? modelToGlb(model) : fmt === "stl" ? modelToStl(model) : Buffer.from(modelToObj(model));
        const rel = join(deps.dir, `${model.name}.${fmt}`);
        await writeFile(rel, bytes);
        const target = ctx.workspace ? await resolveInWorkspace(ctx.workspace, rel).catch(() => undefined) : rel;
        lines.push(`Exported ${fmt.toUpperCase()} to ${target ?? rel}.`);
      }
      lines.push(`Render sheet: ${sheetRel}. It is shown to the user; iterate by calling again with { code } or { critique }.`);
      return { output: lines.join(" "), files: [sheetRel], images: [{ mimeType: "image/png", data: Buffer.from(sheet).toString("base64") }] };
    },
  };
}