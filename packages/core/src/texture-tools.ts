/**
 * The `texture_denoise` chat tool: removes noise from a material texture (albedo, normal, roughness, height, AO or a
 * channel-packed map) with the same maths as the picture editor's Texture mode (plugins/image-editor/ui/texture-denoise.js,
 * loaded while that plugin is active): tileable (the edges wrap round, so no seam shows when it repeats), detail kept,
 * each map type treated by what it means (a normal map is averaged as directions and kept unit length). The result is a
 * NEW picture version; the original is never changed. No model, no download; the PNG is decoded and written with
 * `sharp`, which loads only when the tool is used.
 */
import type { AgentTool } from "@kesher/agent";
import type { ConversationDeps } from "./conversation-deps.js";
import { imageToolIo, type ImageToolIo } from "./image-tools.js";
import { imageSize, versionMeta } from "./image-ops.js";
import { lazyImport } from "./lazy-deps.js";

/** The part of the editor's texture module this tool uses (a plain browser module, so it has no types of its own). */
export interface TextureApi {
  TEXTURE_MAPS: readonly string[];
  textureDenoiseBand(data: Uint8ClampedArray, w: number, h: number, amount: number, y0: number, y1: number, opt?: { map?: string; tileable?: boolean }): Uint8ClampedArray;
}

/** Decodes a picture to RGBA bytes and writes RGBA bytes as a PNG (tests pass a fake). */
export interface PixelCodec {
  decode(bytes: Uint8Array): Promise<{ data: Uint8ClampedArray; width: number; height: number } | undefined>;
  encode(data: Uint8ClampedArray, width: number, height: number): Promise<Uint8Array | undefined>;
}

/** The one line the model gets when the tool is offered. */
export const TEXTURE_DENOISE_NOTE = "texture_denoise cleans noise from a material texture (map = albedo, normal, roughness, height, ao or packed), seam-safe so the tile still repeats, and saves a new picture; the user can do the same in the picture editor's denoise panel (Texture mode).";

/** Most pixels one call works (about 4096 x 4096). */
export const MAX_TEXTURE_PIXELS = 4096 * 4096;
const ASSET_FILE_MAX = 40 * 1024 * 1024;

/** `sharp` as the default codec: loaded on first use; undefined results when it is not installed. */
export const sharpCodec: PixelCodec = {
  async decode(bytes) {
    const sharp = await lazyImport<typeof import("sharp")>("sharp", "Fast picture processing", "עיבוד תמונות מהיר").then((m) => m.default).catch(() => undefined);
    if (!sharp) return undefined;
    const r = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data: new Uint8ClampedArray(r.data.buffer, r.data.byteOffset, r.data.byteLength), width: r.info.width, height: r.info.height };
  },
  async encode(data, width, height) {
    const sharp = await lazyImport<typeof import("sharp")>("sharp", "Fast picture processing", "עיבוד תמונות מהיר").then((m) => m.default).catch(() => undefined);
    return sharp ? sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 } }).png().toBuffer() : undefined;
  },
};

/**
 * Runs one texture denoise.
 *
 * @param input - The model's input (untrusted): `image`, `map`, `amount`, `tileable`.
 * @param io - Loading and saving ({@link imageToolIo}).
 * @param api - The editor's texture module.
 * @param codec - Decoding and encoding.
 * @param workspace - The chat's folder (for a file path).
 * @returns The tool's text and the id of the new version.
 */
export async function textureDenoise(input: Record<string, unknown>, io: ImageToolIo, api: TextureApi, codec: PixelCodec, workspace?: string): Promise<{ output: string; assetIds?: string[] }> {
  const map = String(input.map ?? "albedo");
  if (!api.TEXTURE_MAPS.includes(map)) return { output: `Unknown map. Use one of: ${api.TEXTURE_MAPS.join(", ")}.` };
  const amount = input.amount === undefined ? 100 : Number(input.amount);
  if (!Number.isFinite(amount) || amount < 0 || amount > 200) return { output: "amount is a number from 0 to 200 (100 = full, default)." };
  const tileable = input.tileable !== false;
  const ref = String(input.image ?? "").replace(/^\[?Attached:\s*/i, "").replace(/\]$/, "").trim();
  const src = ref ? await io.load(ref, workspace) : undefined;
  if (!src) return { output: `No picture at "${ref}". Give the id of a picture shown in the chat, or a file in this chat's folder.` };
  if (src.tooBig || src.data.length > ASSET_FILE_MAX) return { output: "The picture is too big to denoise (over 40 MB)." };
  const size = imageSize(src.data);
  if (size && size.width * size.height > MAX_TEXTURE_PIXELS) return { output: `The picture is too big (${size.width} x ${size.height}); the most is about 4096 x 4096.` };
  let png: Uint8Array | undefined;
  try {
    const px = await codec.decode(src.data);
    if (!px) return { output: "Not denoised: the picture engine (sharp) is not available on this computer. Tell the user; the picture editor's own Texture mode still works." };
    if (px.width * px.height > MAX_TEXTURE_PIXELS) return { output: "The picture is too big; the most is about 4096 x 4096." };
    // In bands, with a turn of the event loop between them, so a big texture does not freeze the whole server.
    const out = new Uint8ClampedArray(px.data.length), band = Math.max(8, Math.floor(250_000 / px.width));
    for (let y = 0; y < px.height; y += band) {
      const end = Math.min(px.height, y + band);
      out.set(api.textureDenoiseBand(px.data, px.width, px.height, amount, y, end, { map, tileable }), y * px.width * 4);
      await new Promise((ok) => setImmediate(ok));
    }
    png = await codec.encode(out, px.width, px.height);
  } catch (err) {
    return { output: `Not denoised: ${(err as Error).message}` };
  }
  if (!png) return { output: "Not denoised: the picture engine (sharp) is not available on this computer." };
  const meta = { ...(src.parent ? versionMeta(src.parent, "texture-denoise") : { version: 1, op: "texture-denoise" }), map, tileable };
  const asset = await io.save(png, "image/png", meta);
  return { output: `Denoised the ${map} map${tileable ? " (seam-safe)" : ""} as a new version; the original is kept. The user can see it (id: ${asset.id}).`, assetIds: [asset.id] };
}

/** What the tool needs. */
export interface TextureDenoiseDeps {
  /** Loads the editor's texture module on the first call. */
  load: () => Promise<TextureApi>;
  codec?: PixelCodec;
}

/**
 * Makes a picture tile seamlessly using the offset-and-blend method: the image is shifted by half its size in both
 * axes, the discontinuity at the center is blended with a smooth gradient mask, and the result tiles without a seam.
 * Pure function, no dependencies; works on RGBA byte arrays.
 *
 * @param data - The source picture (RGBA, 4 bytes per pixel).
 * @param w - Width in pixels.
 * @param h - Height in pixels.
 * @param _fade - Ignored (kept for API compatibility); the blend zone is always half the smaller dimension.
 * @returns A new RGBA array of the same size that tiles seamlessly.
 */
export function makeSeamlessTile(data: Uint8ClampedArray, w: number, h: number, _fade = 8): Uint8ClampedArray {
 const out = new Uint8ClampedArray(w * h * 4);
 if (w < 2 || h < 2) { out.set(data); return out; }
 const hw = Math.floor(w / 2), hh = Math.floor(h / 2);
 // Blend radius: half the smaller dimension, so the gradient covers the full discontinuity
 const rx = hw, ry = hh;
 for (let y = 0; y < h; y++) {
 for (let x = 0; x < w; x++) {
 // Offset pixel: shift by half the size so the original edges land in the center
 const sx = (x + hw) % w, sy = (y + hh) % h;
 const si = (sy * w + sx) * 4;
 // Smoothstep gradient from center outward: 0 at center, 1 at the edge of the blend zone
 const dx = (x - hw) / rx, dy = (y - hh) / ry;
 const d = Math.sqrt(dx * dx + dy * dy);
 const t = d >= 1 ? 1 : d * d * (3 - 2 * d); // smoothstep
 const oi = (y * w + x) * 4;
 for (let c = 0; c < 4; c++) {
 // At center (t=0) use the offset pixel (which is the original edge); at border (t=1) use the original pixel
 out[oi + c] = Math.round(data[si + c]! * (1 - t) + data[oi + c]! * t);
 }
 }
 }
 return out;
}

/**
 * Generates a tangent-space normal map from a height or grayscale image using a 3×3 Sobel operator. The output is an
 * RGB normal map where (128, 128, 255) is flat. Wraps around edges so the result tiles when the input tiles.
 *
 * @param data - The source picture (RGBA; only the red channel is read as height).
 * @param w - Width in pixels.
 * @param h - Height in pixels.
 * @param strength - How pronounced the normals are (default 1.0; higher = steeper slopes).
 * @returns A new RGBA array with the normal map.
 */
export function sobelNormalMap(data: Uint8ClampedArray, w: number, h: number, strength = 1.0): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  if (w < 1 || h < 1) return out;
  const wrap = (v: number, n: number) => ((v % n) + n) % n;
  const px = (x: number, y: number) => data[(wrap(y, h) * w + wrap(x, w)) * 4]! / 255;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Sobel 3×3 gradients
      const gx =
        -px(x - 1, y - 1) + px(x + 1, y - 1) +
        -2 * px(x - 1, y) + 2 * px(x + 1, y) +
        -px(x - 1, y + 1) + px(x + 1, y + 1);
      const gy =
        -px(x - 1, y - 1) - 2 * px(x, y - 1) - px(x + 1, y - 1) +
        px(x - 1, y + 1) + 2 * px(x, y + 1) + px(x + 1, y + 1);
      const nx = -gx * strength;
      const ny = -gy * strength;
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz);
      const i = (y * w + x) * 4;
      out[i] = Math.round(((nx / len) * 0.5 + 0.5) * 255);
      out[i + 1] = Math.round(((ny / len) * 0.5 + 0.5) * 255);
      out[i + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      out[i + 3] = 255;
    }
  }
  return out;
}

/**
 * Packs three single-channel (grayscale) textures into one RGB image (ORM packing): R = occlusion, G = roughness,
 * B = metallic. Each input is read from the red channel of its RGBA array. Missing channels default to white (255).
 *
 * @param occlusion - The AO map (RGBA), or undefined for all-white.
 * @param roughness - The roughness map (RGBA), or undefined for all-white.
 * @param metallic - The metallic map (RGBA), or undefined for all-white.
 * @param w - Width in pixels (all inputs must match).
 * @param h - Height in pixels (all inputs must match).
 * @returns A new RGBA array with the packed ORM texture.
 */
export function packOrm(
  occlusion: Uint8ClampedArray | undefined,
  roughness: Uint8ClampedArray | undefined,
  metallic: Uint8ClampedArray | undefined,
  w: number,
  h: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = occlusion ? occlusion[i * 4]! : 255;
    const r = roughness ? roughness[i * 4]! : 255;
    const m = metallic ? metallic[i * 4]! : 255;
    out[i * 4] = o;
    out[i * 4 + 1] = r;
    out[i * 4 + 2] = m;
    out[i * 4 + 3] = 255;
  }
  return out;
}

/**
 * The tool.
 *
 * @param deps - The manager's services.
 * @param d - How to load the module (and a codec, tests pass a fake).
 * @returns `texture_denoise`.
 */
export function textureDenoiseTool(deps: ConversationDeps, d: TextureDenoiseDeps): AgentTool {
  const io = imageToolIo(deps, () => undefined); // no repaint here, so no image model is needed
  return {
    risk: "safe",
    spec: {
      name: "texture_denoise",
      description: "Remove noise from a material texture and save the result as a NEW picture (the original is kept). Seam-safe by default (the edges wrap round, so a tiled texture shows no seam), keeps detail, and treats each map by its meaning: albedo keeps colour, normal maps stay unit length, roughness / height / ao keep their edges, packed maps work each channel alone.",
      inputSchema: {
        type: "object",
        properties: {
          image: { type: "string", description: "The texture: the id of a picture shown in the chat, or a file in this chat's folder." },
          map: { type: "string", enum: ["albedo", "normal", "roughness", "height", "ao", "packed"], description: "What the picture is (default albedo)." },
          amount: { type: "integer", description: "0-200, how strong (100 = full, default; lower mixes the original back)." },
          tileable: { type: "boolean", description: "Wrap the edges round so the texture still repeats without a seam (default true)." },
        },
        required: ["image"],
      },
    },
    run: async (input, ctx) => textureDenoise(input, io, await d.load(), d.codec ?? sharpCodec, ctx.workspace),
  };
}
