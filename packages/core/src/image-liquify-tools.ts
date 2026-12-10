/**
 * The `liquify_image` chat tool: reshapes a picture with the picture editor's Liquify-lite (plugins/image-editor/ui/liquify.js,
 * loaded while that plugin is active): push the picture along a line, bloat, pucker or twirl a round area, for example to
 * slim a face, lift a corner of a smile or straighten a bent edge. The result is a NEW picture version; the original is never
 * changed. No model, no download; the PNG is decoded and written with `sharp`, which loads only when the tool is used.
 */
import type { AgentTool } from "@kesher/agent";
import type { ConversationDeps } from "./conversation-deps.js";
import { imageToolIo, type ImageToolIo } from "./image-tools.js";
import { imageSize, versionMeta } from "./image-ops.js";
import { MAX_TEXTURE_PIXELS, sharpCodec, type PixelCodec } from "./texture-tools.js";

/** The part of the editor's liquify module this tool uses (a plain browser module, so it has no types of its own). */
export interface LiquifyApi {
  MAX_RADIUS: number;
  MODES: string[];
  liquifyStrokes(data: Uint8ClampedArray, w: number, h: number, strokes: Array<Record<string, unknown>>): number;
}

/** The one line the model gets when the tool is offered. */
export const LIQUIFY_IMAGE_NOTE = "liquify_image reshapes a picture with strokes (mode push / bloat / pucker / twirl at x, y with a radius, push also toX, toY) and saves a new picture; the user can do the same with the picture editor's Liquify tool.";

/** Most strokes one call runs. */
export const MAX_STROKES = 20;
const ASSET_FILE_MAX = 40 * 1024 * 1024;

/**
 * Runs one liquify.
 *
 * @param input - The model's input (untrusted): `image` and `strokes`, each `{mode, x, y, radius, strength?, toX?, toY?, repeat?}` in pixels.
 * @param io - Loading and saving ({@link imageToolIo}).
 * @param api - The editor's liquify module.
 * @param codec - Decoding and encoding.
 * @param workspace - The chat's folder (for a file path).
 * @returns The tool's text and the id of the new version.
 */
export async function liquifyImage(input: Record<string, unknown>, io: ImageToolIo, api: LiquifyApi, codec: PixelCodec, workspace?: string): Promise<{ output: string; assetIds?: string[] }> {
  const list = Array.isArray(input.strokes) ? input.strokes : [];
  if (!list.length) return { output: "Give strokes: a list of {mode, x, y, radius} (push also toX, toY) in pixels of the picture." };
  if (list.length > MAX_STROKES) return { output: `At most ${MAX_STROKES} strokes per call.` };
  const strokes: Array<Record<string, unknown>> = [];
  for (const s of list) {
    const o = (s ?? {}) as Record<string, unknown>;
    const mode = String(o.mode ?? "");
    const nums = [o.x, o.y, o.radius, ...(o.toX === undefined ? [] : [o.toX]), ...(o.toY === undefined ? [] : [o.toY])].map(Number);
    if (!api.MODES.includes(mode)) return { output: `Each stroke's mode is one of: ${api.MODES.join(", ")}.` };
    if (!nums.every(Number.isFinite) || Number(o.radius) < 1 || Number(o.radius) > api.MAX_RADIUS) return { output: `Each stroke needs numbers x, y and a radius from 1 to ${api.MAX_RADIUS}.` };
    if (mode === "push" && (o.toX === undefined || o.toY === undefined)) return { output: "A push stroke needs toX and toY (where the picture is dragged to)." };
    const strength = o.strength === undefined ? 0.5 : Number(o.strength);
    if (!Number.isFinite(strength) || strength < 0 || strength > 1) return { output: "strength is a number from 0 to 1." };
    strokes.push({ mode, x: Number(o.x), y: Number(o.y), radius: Number(o.radius), strength, ...(o.toX === undefined ? {} : { toX: Number(o.toX), toY: Number(o.toY) }), ...(o.repeat === undefined ? {} : { repeat: Number(o.repeat) }) });
  }
  const ref = String(input.image ?? "").replace(/^\[?Attached:\s*/i, "").replace(/\]$/, "").trim();
  const src = ref ? await io.load(ref, workspace) : undefined;
  if (!src) return { output: `No picture at "${ref}". Give the id of a picture shown in the chat, or a file in this chat's folder.` };
  if (src.tooBig || src.data.length > ASSET_FILE_MAX) return { output: "The picture is too big to reshape (over 40 MB)." };
  const size = imageSize(src.data);
  if (size && size.width * size.height > MAX_TEXTURE_PIXELS) return { output: `The picture is too big (${size.width} x ${size.height}); the most is about 4096 x 4096.` };
  let png: Uint8Array | undefined;
  let used = 0;
  try {
    const px = await codec.decode(src.data);
    if (!px) return { output: "Not reshaped: the picture engine (sharp) is not available on this computer. Tell the user; the picture editor's Liquify tool still works." };
    if (px.width * px.height > MAX_TEXTURE_PIXELS) return { output: "The picture is too big; the most is about 4096 x 4096." };
    used = api.liquifyStrokes(px.data, px.width, px.height, strokes);
    if (!used) return { output: "Nothing changed: the strokes are outside the picture, or a push has no length." };
    png = await codec.encode(px.data, px.width, px.height);
  } catch (err) {
    return { output: `Not reshaped: ${(err as Error).message}` };
  }
  if (!png) return { output: "Not reshaped: the picture engine (sharp) is not available on this computer." };
  const meta = { ...(src.parent ? versionMeta(src.parent, "liquify") : { version: 1, op: "liquify" }), strokes: strokes.length };
  const asset = await io.save(png, "image/png", meta);
  return { output: `Reshaped the picture with ${strokes.length} stroke(s) as a new version; the original is kept. The user can see it (id: ${asset.id}).`, assetIds: [asset.id] };
}

/** What the tool needs. */
export interface LiquifyImageDeps {
  /** Loads the editor's liquify module on the first call. */
  load: () => Promise<LiquifyApi>;
  codec?: PixelCodec;
}

/**
 * The tool.
 *
 * @param deps - The manager's services.
 * @param d - How to load the module (and a codec, tests pass a fake).
 * @returns `liquify_image`.
 */
export function liquifyImageTool(deps: ConversationDeps, d: LiquifyImageDeps): AgentTool {
  const io = imageToolIo(deps, () => undefined);
  return {
    risk: "safe",
    spec: {
      name: "liquify_image",
      description: "Reshape part of a picture like Photoshop's Liquify: push it along a line (slim a face, straighten an edge), bloat (swell), pucker (shrink) or twirl a round area. Saves a NEW picture; the original is kept. Positions and sizes are in pixels from the picture's top-left corner.",
      inputSchema: {
        type: "object",
        properties: {
          image: { type: "string", description: "The picture: the id of a picture shown in the chat, or a file in this chat's folder." },
          strokes: { type: "array", maxItems: MAX_STROKES, description: "The strokes, run in order.", items: { type: "object", properties: { mode: { type: "string", enum: ["push", "bloat", "pucker", "twirl"] }, x: { type: "number" }, y: { type: "number" }, radius: { type: "number", description: "1-200." }, strength: { type: "number", description: "0-1, default 0.5 (bloat, pucker, twirl)." }, toX: { type: "number", description: "Push: where the picture is dragged to." }, toY: { type: "number" }, repeat: { type: "number", description: "Bloat, pucker, twirl without toX/toY: how many times in place, 1-20." } }, required: ["mode", "x", "y", "radius"] } },
        },
        required: ["image", "strokes"],
      },
    },
    run: async (input, ctx) => liquifyImage(input, io, await d.load(), d.codec ?? sharpCodec, ctx.workspace),
  };
}
