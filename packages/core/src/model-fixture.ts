/** Small GLB builders for the 3D mesh tool tests (not shipped code: only the tests import it). */
import { join } from "node:path";
import { loadSkin } from "./model-bones-tool.js";
import type { GlbApi } from "./model-glb-edit.js";

/** The skin module of the editor (the GLB reader and writer). */
export const glbApi: Promise<GlbApi> = loadSkin(join(import.meta.dirname, "../../../plugins/model-editor/ui/skin.js"));

/** The corners of a unit cube and its 12 triangles, all facing outwards. */
export const CUBE_P = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];
export const CUBE_I = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];

/** A GLB with one node "Box" holding one triangle primitive made of the given arrays (indices are optional). */
export async function meshGlb(m: { positions: number[]; index?: number[]; uv?: number[]; normals?: number[] }, name = "Box"): Promise<Uint8Array> {
  const api = await glbApi;
  const parts: Array<{ data: ArrayBufferView; type: string; ct: number; count: number; target: number; extra?: object }> = [];
  const n = m.positions.length / 3;
  parts.push({ data: new Float32Array(m.positions), type: "VEC3", ct: 5126, count: n, target: 34962, extra: { min: [0, 0, 0], max: [1, 1, 1] } });
  if (m.index) parts.push({ data: new Uint32Array(m.index), type: "SCALAR", ct: 5125, count: m.index.length, target: 34963 });
  if (m.uv) parts.push({ data: new Float32Array(m.uv), type: "VEC2", ct: 5126, count: n, target: 34962 });
  if (m.normals) parts.push({ data: new Float32Array(m.normals), type: "VEC3", ct: 5126, count: n, target: 34962 });
  let total = 0;
  const offsets = parts.map((p) => { const o = total; total += (p.data.byteLength + 3) & ~3; return o; });
  const bin = new Uint8Array(total);
  parts.forEach((p, i) => bin.set(new Uint8Array(p.data.buffer, p.data.byteOffset, p.data.byteLength), offsets[i]));
  let at = 0;
  const attrs: Record<string, number> = { POSITION: at++ };
  const prim: Record<string, unknown> = { attributes: attrs };
  if (m.index) prim.indices = at++;
  if (m.uv) attrs.TEXCOORD_0 = at++;
  if (m.normals) attrs.NORMAL = at++;
  const json = {
    asset: { version: "2.0" }, scenes: [{ nodes: [0] }], scene: 0,
    nodes: [{ name, mesh: 0 }], meshes: [{ name: `${name}Mesh`, primitives: [prim] }],
    accessors: parts.map((p, i) => ({ bufferView: i, componentType: p.ct, count: p.count, type: p.type, ...(p.extra ?? {}) })),
    bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: offsets[i], byteLength: p.data.byteLength, target: p.target })),
    buffers: [{ byteLength: bin.length }],
  };
  return new Uint8Array(api.writeGlb(json as never, bin));
}
