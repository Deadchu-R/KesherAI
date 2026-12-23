/**
 * The `style_image` chat tool: adds the picture editor's layer styles (drop shadow, outer glow, stroke, colour overlay, inner shadow,
 * bevel) to a picture's own transparent shape, with the same maths as the editor's Layer styles panel
 * (plugins/image-editor/ui/layer-styles.js, loaded while that plugin is active). The result is a NEW picture version,
 * larger by the room the shadow or glow needs; the original is never changed. No model, no download; the PNG is decoded
 * and written with `sharp`, which loads only when the tool is used.
 */
import type { AgentTool } from "@kesher/agent";
import type { ConversationDeps } from "./conversation-deps.js";
import { imageToolIo, type ImageToolIo } from "./image-tools.js";
import { imageSize, versionMeta } from "./image-ops.js";
import { MAX_TEXTURE_PIXELS, sharpCodec, type PixelCodec } from "./texture-tools.js";

/** The part of the editor's layer-styles module this tool uses (a plain browser module, so it has no types of its own). */
export interface LayerStylesApi {
  cleanStyles(raw: unknown): Record<string, unknown> | undefined;
  renderStyles(data: Uint8ClampedArray, w: number, h: number, styles: unknown): { data: Uint8ClampedArray; width: number; height: number; margin: number };
}

/** The one line the model gets when the tool is offered. */
export const STYLE_IMAGE_NOTE = "style_image adds a drop shadow, inner shadow, outer glow, stroke, colour overlay or bevel to a picture's transparent shape (a cut-out, a logo, a sprite) and saves a new picture, a little larger for the shadow; the user can do the same, non-destructively, in the picture editor's Layer styles (fx) panel.";

const ASSET_FILE_MAX = 40 * 1024 * 1024;
const KINDS = ["shadow", "glow", "stroke", "overlay", "inner", "bevel"] as const;

/**
 * Runs one styling.
 *
 * @param input - The model's input (untrusted): `image` and any of `shadow`, `glow`, `stroke`, `overlay`, `inner`, `bevel` (objects of settings).
 * @param io - Loading and saving ({@link imageToolIo}).
 * @param api - The editor's layer-styles module.
 * @param codec - Decoding and encoding.
 * @param workspace - The chat's folder (for a file path).
 * @returns The tool's text and the id of the new version.
 */
export async function styleImage(input: Record<string, unknown>, io: ImageToolIo, api: LayerStylesApi, codec: PixelCodec, workspace?: string): Promise<{ output: string; assetIds?: string[] }> {
  const raw: Record<string, unknown> = {};
  for (const k of KINDS) if (input[k] && typeof input[k] === "object") raw[k] = { on: true, ...(input[k] as object) };
  const styles = api.cleanStyles(raw);
  if (!styles) return { output: `Give at least one style to add: ${KINDS.join(", ")} (each an object of settings, e.g. shadow: {distance: 10, blur: 12}).` };
  const ref = String(input.image ?? "").replace(/^\[?Attached:\s*/i, "").replace(/\]$/, "").trim();
  const src = ref ? await io.load(ref, workspace) : undefined;
  if (!src) return { output: `No picture at "${ref}". Give the id of a picture shown in the chat, or a file in this chat's folder.` };
  if (src.tooBig || src.data.length > ASSET_FILE_MAX) return { output: "The picture is too big to style (over 40 MB)." };
  const size = imageSize(src.data);
  if (size && size.width * size.height > MAX_TEXTURE_PIXELS) return { output: `The picture is too big (${size.width} x ${size.height}); the most is about 4096 x 4096.` };
  let png: Uint8Array | undefined;
  try {
    const px = await codec.decode(src.data);
    if (!px) return { output: "Not styled: the picture engine (sharp) is not available on this computer. Tell the user; the picture editor's Layer styles panel still works." };
    if (px.width * px.height > MAX_TEXTURE_PIXELS) return { output: "The picture is too big; the most is about 4096 x 4096." };
    const r = api.renderStyles(px.data, px.width, px.height, styles);
    png = await codec.encode(r.data, r.width, r.height);
  } catch (err) {
    return { output: `Not styled: ${(err as Error).message}` };
  }
  if (!png) return { output: "Not styled: the picture engine (sharp) is not available on this computer." };
  const meta = { ...(src.parent ? versionMeta(src.parent, "layer-style") : { version: 1, op: "layer-style" }), styles: Object.keys(styles) };
  const asset = await io.save(png, "image/png", meta);
  return { output: `Added ${Object.keys(styles).join(", ")} as a new version; the original is kept. The user can see it (id: ${asset.id}). A picture with no transparent area has nothing to outline: shadow and stroke follow the transparent shape.`, assetIds: [asset.id] };
}

/** What the tool needs. */
export interface StyleImageDeps {
  /** Loads the editor's layer-styles module on the first call. */
  load: () => Promise<LayerStylesApi>;
  codec?: PixelCodec;
}

/**
 * The tool.
 *
 * @param deps - The manager's services.
 * @param d - How to load the module (and a codec, tests pass a fake).
 * @returns `style_image`.
 */
export function styleImageTool(deps: ConversationDeps, d: StyleImageDeps): AgentTool {
  const io = imageToolIo(deps, () => undefined);
  const colour = { type: "string", description: "#rrggbb" };
  const opacity = { type: "integer", description: "0-100" };
  return {
    risk: "safe",
    spec: {
      name: "style_image",
      description: "Add layer styles to a picture's transparent shape and save the result as a NEW picture (the original is kept): drop shadow, outer glow, stroke (outside, inside or centred) colour overlay, inner shadow and bevel. Works best on a cut-out with transparency (a logo, sprite, sticker).",
      inputSchema: {
        type: "object",
        properties: {
          image: { type: "string", description: "The picture: the id of a picture shown in the chat, or a file in this chat's folder." },
          shadow: { type: "object", description: "Drop shadow (light from the upper left by default).", properties: { color: colour, opacity, angle: { type: "integer", description: "Light angle in degrees (120 = shadow falls down and right)." }, distance: { type: "integer", description: "0-200 px" }, blur: { type: "integer", description: "0-200 px" }, spread: { type: "integer", description: "0-100 %" } } },
          glow: { type: "object", description: "Outer glow.", properties: { color: colour, opacity, size: { type: "integer", description: "0-200 px" } } },
          stroke: { type: "object", description: "An outline.", properties: { color: colour, opacity, size: { type: "integer", description: "px" }, position: { type: "string", enum: ["outside", "inside", "center"] } } },
          overlay: { type: "object", description: "Recolour the shape.", properties: { color: colour, opacity } },
          inner: { type: "object", description: "Inner shadow (the shape looks cut in).", properties: { color: colour, opacity, angle: { type: "integer", description: "Light angle in degrees." }, distance: { type: "integer", description: "0-200 px" }, blur: { type: "integer", description: "0-200 px" } } },
          bevel: { type: "object", description: "Bevel and emboss: a rounded 3D edge lit from one side.", properties: { color: { type: "string", description: "Highlight, #rrggbb" }, shade: { type: "string", description: "Shadow, #rrggbb" }, opacity, size: { type: "integer", description: "Width of the slope, px" }, soften: { type: "integer", description: "0-30 px" }, angle: { type: "integer", description: "Light angle in degrees (120 = from the upper left)." }, altitude: { type: "integer", description: "Light height, 0-90 degrees." }, direction: { type: "string", enum: ["up", "down"] }, style: { type: "string", enum: ["inner", "outer"], description: "inner (default): inside the shape's edge; outer: round it." } } },
        },
        required: ["image"],
      },
    },
    run: async (input, ctx) => styleImage(input, io, await d.load(), d.codec ?? sharpCodec, ctx.workspace),
  };
}
