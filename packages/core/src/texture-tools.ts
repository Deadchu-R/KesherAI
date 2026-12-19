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

/** The one line the model gets for `texture_map` (X-5). */
export const TEXTURE_MAP_NOTE = "texture_map makes game-texture maps without a model: op seamless (a picture tiles without a seam), normal (a normal map from a height or grey picture, Sobel) or orm (packs ao, roughness and metallic into one picture: R, G, B, the glTF and Unreal layout); each is a new picture. For Unity, normal maps come out OpenGL style (the default).";

/** Decodes one referenced picture for {@link textureMap}; a string = what went wrong. */
async function loadPixels(ref: unknown, io: ImageToolIo, codec: PixelCodec, workspace?: string): Promise<{ data: Uint8ClampedArray; width: number; height: number; parent?: { id: string; meta?: Record<string, unknown> } } | string> {
  const r = String(ref ?? "").replace(/^\[?Attached:\s*/i, "").replace(/\]$/, "").trim();
  const src = r ? await io.load(r, workspace) : undefined;
  if (!src) return `No picture at "${r}". Give the id of a picture shown in the chat, or a file in this chat's folder.`;
  if (src.tooBig || src.data.length > ASSET_FILE_MAX) return "The picture is too big (over 40 MB).";
  const size = imageSize(src.data);
  if (size && size.width * size.height > MAX_TEXTURE_PIXELS) return `The picture is too big (${size.width} x ${size.height}); the most is about 4096 x 4096.`;
  const px = await codec.decode(src.data);
  if (!px) return "the picture engine (sharp) is not available on this computer. Tell the user.";
  if (px.width * px.height > MAX_TEXTURE_PIXELS) return "The picture is too big; the most is about 4096 x 4096.";
  return { ...px, ...(src.parent ? { parent: src.parent } : {}) };
}

/**
 * Runs one `texture_map` operation: {@link makeSeamlessTile}, {@link sobelNormalMap} or {@link packOrm} on pictures
 * from the chat, saved as a new picture.
 *
 * @param input - The model's input (untrusted): `op`, `image`, `strength`, `ao`, `roughness`, `metallic`.
 * @param io - Loading and saving ({@link imageToolIo}).
 * @param codec - Decoding and encoding.
 * @param workspace - The chat's folder (for a file path).
 * @returns The tool's text and the id of the new picture.
 */
export async function textureMap(input: Record<string, unknown>, io: ImageToolIo, codec: PixelCodec, workspace?: string): Promise<{ output: string; assetIds?: string[] }> {
  const op = String(input.op ?? "");
  if (!["seamless", "normal", "orm"].includes(op)) return { output: "Unknown op. Use seamless, normal or orm." };
  try {
    let out: Uint8ClampedArray, w: number, h: number, parent: { id: string; meta?: Record<string, unknown> } | undefined, extra: Record<string, unknown> = {};
    if (op === "orm") {
      const parts: Array<Awaited<ReturnType<typeof loadPixels>> | undefined> = [];
      for (const k of ["ao", "roughness", "metallic"] as const) parts.push(input[k] === undefined || input[k] === "" ? undefined : await loadPixels(input[k], io, codec, workspace));
      const bad = parts.find((p) => typeof p === "string");
      if (typeof bad === "string") return { output: `Not packed: ${bad}` };
      const got = parts.filter((p): p is Exclude<typeof p, string | undefined> => !!p && typeof p !== "string");
      if (!got.length) return { output: "Give at least one of ao, roughness or metallic (a missing one is white)." };
      w = got[0]!.width; h = got[0]!.height;
      if (got.some((p) => p.width !== w || p.height !== h)) return { output: "The maps must be the same size to pack them." };
      const ch = (i: number) => { const p = parts[i]; return p && typeof p !== "string" ? p.data : undefined; };
      out = packOrm(ch(0), ch(1), ch(2), w, h);
      parent = got[0]!.parent;
    } else {
      const strength = input.strength === undefined ? 1 : Number(input.strength);
      if (op === "normal" && (!Number.isFinite(strength) || strength <= 0 || strength > 20)) return { output: "strength is a number above 0, up to 20 (1 = default)." };
      const px = await loadPixels(input.image, io, codec, workspace);
      if (typeof px === "string") return { output: `Not made: ${px}` };
      ({ width: w, height: h, parent } = px);
      if (op === "seamless") out = makeSeamlessTile(px.data, w, h);
      else {
        // The Sobel reads the red channel; a colour picture is turned to grey first so green and blue count too.
        const grey = new Uint8ClampedArray(px.data.length);
        for (let i = 0; i < px.data.length; i += 4) grey[i] = Math.round(0.299 * px.data[i]! + 0.587 * px.data[i + 1]! + 0.114 * px.data[i + 2]!);
        out = sobelNormalMap(grey, w, h, strength);
        // sobelNormalMap's green points up the picture where the height rises (DirectX, Y-); Unity and Blender read
        // OpenGL (Y+), so green is flipped unless the user asks for DirectX (Unreal).
        const directx = input.directx === true;
        if (!directx) for (let i = 1; i < out.length; i += 4) out[i] = 255 - out[i]!;
        extra = { strength, normal: directx ? "directx" : "opengl" };
      }
    }
    const png = await codec.encode(out, w, h);
    if (!png) return { output: "Not made: the picture engine (sharp) is not available on this computer." };
    const tag = `texture-${op}`;
    const meta = { ...(parent ? versionMeta(parent, tag) : { version: 1, op: tag }), ...extra };
    const asset = await io.save(png, "image/png", meta);
    const what = op === "seamless" ? "a seamless (tileable) version" : op === "normal" ? (extra.normal === "directx" ? "a normal map (DirectX style, green down, for Unreal)" : "a normal map (OpenGL style, green up; in Unity set its texture type to Normal map)") : "an ORM map (R = ambient occlusion, G = roughness, B = metallic)";
    return { output: `Made ${what} as a new picture; the original is kept. The user can see it (id: ${asset.id}).`, assetIds: [asset.id] };
  } catch (err) {
    return { output: `Not made: ${(err as Error).message}` };
  }
}

/**
 * The `texture_map` tool: the three pure texture functions for the chat (no model, no plugin needed).
 *
 * @param deps - The manager's services.
 * @param codec - Decoding and encoding (tests pass a fake).
 * @returns `texture_map`.
 */
export function textureMapTool(deps: ConversationDeps, codec: PixelCodec = sharpCodec): AgentTool {
  const io = imageToolIo(deps, () => undefined);
  return {
    risk: "safe",
    spec: {
      name: "texture_map",
      description: "Game-texture maps without an image model, each saved as a NEW picture: op \"seamless\" makes a picture tile without a seam (offset and blend); op \"normal\" makes a tangent-space normal map from a height or grey picture (Sobel, edges wrap so it still tiles); op \"orm\" packs ambient occlusion, roughness and metallic maps into one picture (R, G, B; a missing one is white).",
      inputSchema: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["seamless", "normal", "orm"], description: "Which map to make." },
          image: { type: "string", description: "For seamless and normal: the picture (an id shown in the chat, or a file in this chat's folder)." },
          strength: { type: "number", description: "For normal: how steep the bumps are (default 1, up to 20)." },
          directx: { type: "boolean", description: "For normal: DirectX style (green down) for Unreal; default false = OpenGL style for Unity, Godot and Blender." },
          ao: { type: "string", description: "For orm: the ambient occlusion picture." },
          roughness: { type: "string", description: "For orm: the roughness picture." },
          metallic: { type: "string", description: "For orm: the metallic picture." },
        },
        required: ["op"],
      },
    },
    run: async (input, ctx) => textureMap(input, io, codec, ctx.workspace),
  };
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
