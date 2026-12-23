/**
 * The `effect_image` chat tool: applies the picture editor's live effects (unsharp mask, vignette, film grain, lens blur,
 * tilt-shift) to a picture with the same code as the editor's effect layers (plugins/image-editor/ui/effects.js, loaded
 * while that plugin is active). The result is a NEW picture version, same size; the original is never changed. No model,
 * no download; the PNG is decoded and written with `sharp`, which loads only when the tool is used. A chat picture is one
 * flat layer, so there is nothing to group here: several effects in one call are applied in order, and a lens blur (whose
 * strength is the layer mask in the editor) blurs evenly; the user opens the editor for a mask or layer groups.
 */
import type { AgentTool } from "@kesher/agent";
import type { ConversationDeps } from "./conversation-deps.js";
import { imageToolIo, type ImageToolIo } from "./image-tools.js";
import { imageSize, versionMeta } from "./image-ops.js";
import { MAX_TEXTURE_PIXELS, sharpCodec, type PixelCodec } from "./texture-tools.js";

/** The part of the editor's effects module this tool uses (a plain browser module, so it has no types of its own). */
export interface EffectsApi {
  FX_KINDS: string[];
  cleanFx(raw: unknown): Record<string, number | string> | null;
  isNeutral(fx: Record<string, number | string>): boolean;
  applyFx(data: Uint8ClampedArray, w: number, h: number, fx: Record<string, number | string>, opts?: { mask?: Uint8Array; scale?: number }): void;
}

/** The one line the model gets when the tool is offered. */
export const EFFECT_IMAGE_NOTE = "effect_image sharpens (unsharp), adds a vignette, film grain, a lens blur or a tilt-shift (miniature) look to a whole picture and saves a new version; the user can do the same, live and with a mask, as effect layers in the picture editor's Layers tab.";

/** Most effects one call applies. */
export const MAX_EFFECTS = 6;
const ASSET_FILE_MAX = 40 * 1024 * 1024;

/**
 * Runs the effects in order.
 *
 * @param input - The model's input (untrusted): `image` and `effects`, a list of `{kind, ...settings}`.
 * @param io - Loading and saving ({@link imageToolIo}).
 * @param api - The editor's effects module.
 * @param codec - Decoding and encoding.
 * @param workspace - The chat's folder (for a file path).
 * @returns The tool's text and the id of the new version.
 */
export async function effectImage(input: Record<string, unknown>, io: ImageToolIo, api: EffectsApi, codec: PixelCodec, workspace?: string): Promise<{ output: string; assetIds?: string[] }> {
  const list = Array.isArray(input.effects) ? input.effects : [];
  if (!list.length) return { output: `Give effects: a list of {kind, ...settings}, kind one of ${api.FX_KINDS.join(", ")}.` };
  if (list.length > MAX_EFFECTS) return { output: `At most ${MAX_EFFECTS} effects per call.` };
  const fxs: Array<Record<string, number | string>> = [];
  for (const raw of list) {
    const fx = api.cleanFx(raw);
    if (!fx) return { output: `Unknown effect. Each needs a kind: ${api.FX_KINDS.join(", ")}.` };
    if (!api.isNeutral(fx)) fxs.push(fx);
  }
  if (!fxs.length) return { output: "Nothing to do: every effect was at zero strength." };
  const ref = String(input.image ?? "").replace(/^\[?Attached:\s*/i, "").replace(/\]$/, "").trim();
  const src = ref ? await io.load(ref, workspace) : undefined;
  if (!src) return { output: `No picture at "${ref}". Give the id of a picture shown in the chat, or a file in this chat's folder.` };
  if (src.tooBig || src.data.length > ASSET_FILE_MAX) return { output: "The picture is too big for effects (over 40 MB)." };
  const size = imageSize(src.data);
  if (size && size.width * size.height > MAX_TEXTURE_PIXELS) return { output: `The picture is too big (${size.width} x ${size.height}); the most is about 4096 x 4096.` };
  let png: Uint8Array | undefined;
  try {
    const px = await codec.decode(src.data);
    if (!px) return { output: "No effect applied: the picture engine (sharp) is not available on this computer. Tell the user; the picture editor's effect layers still work." };
    if (px.width * px.height > MAX_TEXTURE_PIXELS) return { output: "The picture is too big; the most is about 4096 x 4096." };
    for (const fx of fxs) {
      api.applyFx(px.data, px.width, px.height, fx);
      await new Promise((ok) => setImmediate(ok)); // a turn of the event loop between effects
    }
    png = await codec.encode(px.data, px.width, px.height);
  } catch (err) {
    return { output: `No effect applied: ${(err as Error).message}` };
  }
  if (!png) return { output: "No effect applied: the picture engine (sharp) is not available on this computer." };
  const kinds = fxs.map((f) => String(f.kind));
  const meta = { ...(src.parent ? versionMeta(src.parent, "effect") : { version: 1, op: "effect" }), effects: kinds };
  const asset = await io.save(png, "image/png", meta);
  return { output: `Applied ${kinds.join(", ")} as a new version; the original is kept. The user can see it (id: ${asset.id}).`, assetIds: [asset.id] };
}

/** What the tool needs. */
export interface EffectImageDeps {
  /** Loads the editor's effects module on the first call. */
  load: () => Promise<EffectsApi>;
  codec?: PixelCodec;
}

/**
 * The tool.
 *
 * @param deps - The manager's services.
 * @param d - How to load the module (and a codec, tests pass a fake).
 * @returns `effect_image`.
 */
export function effectImageTool(deps: ConversationDeps, d: EffectImageDeps): AgentTool {
  const io = imageToolIo(deps, () => undefined);
  const num = (description: string) => ({ type: "number", description });
  return {
    risk: "safe",
    spec: {
      name: "effect_image",
      description: "Apply live-style effects to a whole picture and save the result as a NEW picture (the original is kept): unsharp (sharpen), vignette (darken or lighten the edges), grain (film grain), lensblur (even soft blur), tiltshift (a sharp band, the rest blurred: a miniature look) and blur (Gaussian blur). Several effects run in the order given.",
      inputSchema: {
        type: "object",
        properties: {
          image: { type: "string", description: "The picture: the id of a picture shown in the chat, or a file in this chat's folder." },
          effects: {
            type: "array", maxItems: MAX_EFFECTS,
            items: {
              type: "object",
              properties: {
                kind: { type: "string", enum: ["unsharp", "vignette", "grain", "lensblur", "tiltshift", "blur"] },
                amount: num("unsharp 0-500 %, vignette -100..100 (negative lightens), grain 0-100"),
                radius: num("px: unsharp 0.1-20, lensblur, tiltshift and blur 0-60"),
                threshold: num("unsharp: 0-100 levels left alone"),
                size: num("vignette: how much stays clear 0-100; grain: grain size 1-10 px"),
                feather: num("vignette and tiltshift: softness 0-100"),
                roundness: num("vignette: 0 follows the picture, 100 is a circle"),
                colour: num("grain: 0 grey, 100 coloured"),
                seed: num("grain: pattern 1-999"),
                center: num("tiltshift: middle of the sharp band, 0-100 % of the height"),
                band: num("tiltshift: width of the sharp band, 0-100 % of the height"),
                angle: num("tiltshift: tilt in degrees, -90..90"),
              },
              required: ["kind"],
            },
          },
        },
        required: ["image", "effects"],
      },
    },
    run: async (input, ctx) => effectImage(input, io, await d.load(), d.codec ?? sharpCodec, ctx.workspace),
  };
}
