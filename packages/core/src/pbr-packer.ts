/**
 * Packs PBR maps for an engine (WORK_LIST "Muse-parity asset pipelines", slice 1):
 * - normal convention: OpenGL (green up; Unity, Blender, Godot) or DirectX (green down; Unreal) by flipping green;
 * - Unity HDRP mask map: R metallic, G ambient occlusion, B detail mask, A smoothness (1 - roughness);
 * - ORM (Unreal, glTF): R occlusion, G roughness, B metallic.
 */
import { encodePng, readPicture, type Picture } from "./pbr-flow.js";

/** The normal-map green convention. */
export type NormalConvention = "opengl" | "directx";

/** The engine each convention is for (the chat's tool picks it from the target engine). */
export const NORMAL_CONVENTION_BY_ENGINE: Record<string, NormalConvention> = { unity: "opengl", godot: "opengl", blender: "opengl", unreal: "directx" };

/**
 * Flips a normal map's green channel (OpenGL and DirectX differ only there).
 *
 * @param normal - The normal map as a picture (RGB or RGBA).
 * @returns A new picture with green inverted.
 */
export function flipNormalGreen(normal: Picture): Picture {
  if (normal.ch < 3) throw new Error("A normal map needs at least 3 channels.");
  const data = Uint8Array.from(normal.data);
  for (let i = 1; i < data.length; i += normal.ch) data[i] = 255 - data[i]!;
  return { ...normal, data };
}

/**
 * Converts a normal map PNG between conventions.
 *
 * @param png - The normal map.
 * @param from - The convention it is in.
 * @param to - The convention wanted.
 * @returns The PNG for `to` (the same bytes when the conventions match), or undefined when the PNG cannot be read.
 */
export function convertNormalPng(png: Uint8Array, from: NormalConvention, to: NormalConvention): Uint8Array | undefined {
  if (from === to) return png;
  const pic = readPicture(png);
  if (!pic || pic.ch < 3) return undefined;
  const f = flipNormalGreen(pic);
  return encodePng(f.w, f.h, f.ch === 4 ? 4 : 3, f.data);
}

/** One channel of a picture (grey maps have one; colour maps use their red). A missing map gives `fill`. */
function channel(p: Picture | undefined, w: number, h: number, fill: number, invert = false): Uint8Array {
  const out = new Uint8Array(w * h).fill(fill);
  if (!p) return out;
  if (p.w !== w || p.h !== h) throw new Error(`Map sizes differ (${p.w}x${p.h} vs ${w}x${h}).`);
  for (let i = 0; i < out.length; i++) {
    const v = p.data[i * p.ch]!;
    out[i] = invert ? 255 - v : v;
  }
  return out;
}

/** The maps to pack, as pictures (any may be missing). */
export interface PackInput {
  roughness?: Picture;
  ao?: Picture;
  metallic?: Picture;
}

/**
 * Packs maps into one RGBA or RGB texture.
 *
 * @param kind - "unity-mask" (HDRP mask map, RGBA) or "orm" (RGB).
 * @param m - The source maps; all must share one size. Missing: metallic 0, AO 255 (no occlusion), roughness 0.6.
 * @returns The packed PNG.
 */
export function packMaps(kind: "unity-mask" | "orm", m: PackInput): Uint8Array {
  const ref = m.roughness ?? m.ao ?? m.metallic;
  if (!ref) throw new Error("Give at least one map to pack.");
  const { w, h } = ref;
  const metal = channel(m.metallic, w, h, 0);
  const ao = channel(m.ao, w, h, 255);
  const rough = channel(m.roughness, w, h, 153);
  const n = w * h;
  if (kind === "orm") {
    const out = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) { out[i * 3] = ao[i]!; out[i * 3 + 1] = rough[i]!; out[i * 3 + 2] = metal[i]!; }
    return encodePng(w, h, 3, out);
  }
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = metal[i]!;
    out[i * 4 + 1] = ao[i]!;
    out[i * 4 + 2] = 0;
    out[i * 4 + 3] = 255 - rough[i]!;
  }
  return encodePng(w, h, 4, out);
}
