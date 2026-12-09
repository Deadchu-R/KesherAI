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
