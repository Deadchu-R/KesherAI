/**
 * The `heal_image` chat tool: removes small blemishes (a spot, a speck of dust, a pimple, a stray wire) from a picture
 * with the picture editor's Spot Healing (plugins/image-editor/ui/retouch.js, loaded while that plugin is active): for
 * each spot a matching nearby place gives the texture and the spot's own surroundings give the colour and light, so no
 * edge shows. The result is a NEW picture version; the original is never changed. No model, no download; the PNG is
 * decoded and written with `sharp`, which loads only when the tool is used.
 */
import type { AgentTool } from "@kesher/agent";
import type { ConversationDeps } from "./conversation-deps.js";
import { imageToolIo, type ImageToolIo } from "./image-tools.js";
import { imageSize, versionMeta } from "./image-ops.js";
import { MAX_TEXTURE_PIXELS, sharpCodec, type PixelCodec } from "./texture-tools.js";

/** The part of the editor's retouch module this tool uses (a plain browser module, so it has no types of its own). */
export interface RetouchApi {
  MAX_RADIUS: number;
  spotHeal(data: Uint8ClampedArray, w: number, h: number, cx: number, cy: number, r: number, healAlpha?: boolean): { dx: number; dy: number } | null;
}

/** The one line the model gets when the tool is offered. */
export const HEAL_IMAGE_NOTE = "heal_image removes small blemishes at given pixel positions (spots: x, y, radius) by blending in a nearby matching texture, and saves a new picture; the user can do the same with the picture editor's Spot healing tool (J).";

/** Most spots one call heals. */
export const MAX_SPOTS = 40;
const ASSET_FILE_MAX = 40 * 1024 * 1024;

/**
 * Runs one healing.
 *
 * @param input - The model's input (untrusted): `image` and `spots`, a list of `{x, y, radius}` in pixels, plus an optional `healAlpha` boolean.
 * @param io - Loading and saving ({@link imageToolIo}).
 * @param api - The editor's retouch module.
 * @param codec - Decoding and encoding.
 * @param workspace - The chat's folder (for a file path).
 * @returns The tool's text and the id of the new version.
 */
export async function healImage(input: Record<string, unknown>, io: ImageToolIo, api: RetouchApi, codec: PixelCodec, workspace?: string): Promise<{ output: string; assetIds?: string[] }> {
  const healAlpha = input.healAlpha === true;
  const list = Array.isArray(input.spots) ? input.spots : [];
  if (!list.length) return { output: "Give spots to heal: a list of {x, y, radius} in pixels of the picture." };
  if (list.length > MAX_SPOTS) return { output: `At most ${MAX_SPOTS} spots per call.` };
  const spots: Array<{ x: number; y: number; r: number }> = [];
  for (const s of list) {
    const o = (s ?? {}) as Record<string, unknown>;
    const x = Number(o.x), y = Number(o.y), r = Number(o.radius ?? 6);
    if (![x, y, r].every(Number.isFinite) || r < 1 || r > api.MAX_RADIUS) return { output: `Each spot needs numbers x, y and a radius from 1 to ${api.MAX_RADIUS}.` };
    spots.push({ x, y, r });
  }
  const ref = String(input.image ?? "").replace(/^\[?Attached:\s*/i, "").replace(/\]$/, "").trim();
  const src = ref ? await io.load(ref, workspace) : undefined;
  if (!src) return { output: `No picture at "${ref}". Give the id of a picture shown in the chat, or a file in this chat's folder.` };
  if (src.tooBig || src.data.length > ASSET_FILE_MAX) return { output: "The picture is too big to heal (over 40 MB)." };
  const size = imageSize(src.data);
  if (size && size.width * size.height > MAX_TEXTURE_PIXELS) return { output: `The picture is too big (${size.width} x ${size.height}); the most is about 4096 x 4096.` };
  let png: Uint8Array | undefined;
  let healed = 0;
  try {
    const px = await codec.decode(src.data);
    if (!px) return { output: "Not healed: the picture engine (sharp) is not available on this computer. Tell the user; the picture editor's Spot healing still works." };
    if (px.width * px.height > MAX_TEXTURE_PIXELS) return { output: "The picture is too big; the most is about 4096 x 4096." };
    for (const s of spots) {
      if (s.x < 0 || s.y < 0 || s.x >= px.width || s.y >= px.height) continue;
      if (api.spotHeal(px.data, px.width, px.height, s.x, s.y, s.r, healAlpha)) healed++;
      await new Promise((ok) => setImmediate(ok)); // a turn of the event loop between spots
    }
    if (!healed) return { output: "Nothing healed: the spots are outside the picture, or it is too small to find a matching place nearby." };
    png = await codec.encode(px.data, px.width, px.height);
  } catch (err) {
    return { output: `Not healed: ${(err as Error).message}` };
  }
  if (!png) return { output: "Not healed: the picture engine (sharp) is not available on this computer." };
  const meta = { ...(src.parent ? versionMeta(src.parent, "heal") : { version: 1, op: "heal" }), spots: healed };
  const asset = await io.save(png, "image/png", meta);
  return { output: `Healed ${healed} of ${spots.length} spot(s) as a new version; the original is kept. The user can see it (id: ${asset.id}).`, assetIds: [asset.id] };
}

/** What the tool needs. */
export interface HealImageDeps {
  /** Loads the editor's retouch module on the first call. */
  load: () => Promise<RetouchApi>;
  codec?: PixelCodec;
}

/**
 * The tool.
 *
 * @param deps - The manager's services.
 * @param d - How to load the module (and a codec, tests pass a fake).
 * @returns `heal_image`.
 */
export function healImageTool(deps: ConversationDeps, d: HealImageDeps): AgentTool {
  const io = imageToolIo(deps, () => undefined);
  return {
    risk: "safe",
    spec: {
      name: "heal_image",
      description: "Remove small blemishes (spots, dust, pimples, a stray cable) from a picture at the given pixel positions and save the result as a NEW picture (the original is kept). Each spot is blended from a matching nearby texture, so it does not look pasted. For removing a large object use edit_image (inpaint) instead.",
      inputSchema: {
        type: "object",
        properties: {
          image: { type: "string", description: "The picture: the id of a picture shown in the chat, or a file in this chat's folder." },
          spots: { type: "array", maxItems: MAX_SPOTS, description: "The blemishes, in pixels from the picture's top-left corner.", items: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, radius: { type: "number", description: "How far the blemish reaches, 1-200 (default 6)." } }, required: ["x", "y"] } },
          healAlpha: { type: "boolean", description: "Also heal the alpha channel (premultiplied colour, so a transparent source pixel adds no colour). Default off." },
        },
        required: ["image", "spots"],
      },
    },
    run: async (input, ctx) => healImage(input, io, await d.load(), d.codec ?? sharpCodec, ctx.workspace),
  };
}
