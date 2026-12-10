/**
 * The `export_image` chat tool: writes a picture at the sizes of the picture editor's "Export sizes" presets
 * (plugins/image-editor/ui/export-presets.js, loaded while that plugin is active): social posts, stories, link previews,
 * web sizes, app icons. Each size is a NEW picture the user can see and save; the original is never changed. The crop and
 * padding come from the preset's plan (the editor's own maths); the pixels are resized and encoded by `sharp`, loaded only
 * when the tool is used.
 */
import type { AgentTool } from "@kesher/agent";
import type { ConversationDeps } from "./conversation-deps.js";
import { imageToolIo, type ImageToolIo } from "./image-tools.js";
import { imageSize, versionMeta } from "./image-ops.js";
import { MAX_TEXTURE_PIXELS } from "./texture-tools.js";
import { lazyImport } from "./lazy-deps.js";

/** A preset as the editor's module describes it. */
export interface ExportPreset { id: string; en: string; w: number; h: number; fit: string; format: string; quality: number }
/** Where a picture goes inside a preset's size (the editor's `planExport`). */
export interface ExportPlan { w: number; h: number; sx: number; sy: number; sw: number; sh: number; dx: number; dy: number; dw: number; dh: number; pad: boolean }
/** The part of the editor's module this tool uses. */
export interface ExportApi {
  PRESETS: ExportPreset[];
  MAX_PRESETS: number;
  cleanPresetIds(ids: unknown): string[];
  /** Typed sizes to presets (clamped); room = presets already used. */
  cleanCustomPresets(list: unknown, room?: number): ExportPreset[];
  presetById(id: string): ExportPreset | undefined;
  /** A preset with its own quality (JPEG / WebP only; anything not a number leaves it as it is). */
  withQuality(p: ExportPreset, quality: unknown): ExportPreset;
  planExport(w: number, h: number, p: ExportPreset): ExportPlan;
  presetFileName(base: string, p: ExportPreset): string;
  mimeOf(format: string): string;
}
/** Cuts, resizes, pads and encodes one output; undefined when the picture engine is missing. */
export type ExportRenderer = (bytes: Uint8Array, plan: ExportPlan, preset: ExportPreset, background: string) => Promise<Uint8Array | undefined>;

/** The one line the model gets when the tool is offered. */
export const EXPORT_IMAGE_NOTE = "export_image writes a picture at preset sizes (square-1080, story-1080x1920, share-1200x630, web-1600, icon-512 and more; call it with no presets to list them) as new pictures; the user can do the same with the picture editor's Export sizes.";
const ASSET_FILE_MAX = 40 * 1024 * 1024;

/** `sharp` as the default renderer. */
export const sharpRenderer: ExportRenderer = async (bytes, plan, preset, background) => {
  const sharp = await lazyImport<typeof import("sharp")>("sharp", "Fast picture processing", "עיבוד תמונות מהיר").then((m) => m.default).catch(() => undefined);
  if (!sharp) return undefined;
  const part = await sharp(bytes).extract({ left: plan.sx, top: plan.sy, width: plan.sw, height: plan.sh }).resize(plan.dw, plan.dh, { fit: "fill" }).ensureAlpha().png().toBuffer();
  const bg = preset.format === "jpg" ? background : { r: 0, g: 0, b: 0, alpha: 0 };
  let img = sharp({ create: { width: plan.w, height: plan.h, channels: 4, background: bg } }).composite([{ input: part, left: plan.dx, top: plan.dy }]);
  if (preset.format === "jpg") img = img.flatten({ background }).jpeg({ quality: preset.quality });
  else if (preset.format === "webp") img = img.webp({ quality: preset.quality });
  else img = img.png();
  return img.toBuffer();
};

/**
 * Runs one export.
 *
 * @param input - The model's input (untrusted): `image`, `presets` (ids; none = list them), `background` (a #rrggbb colour for JPEG, default white).
 * @param io - Loading and saving ({@link imageToolIo}).
 * @param api - The editor's export module.
 * @param render - Resizing and encoding.
 * @param workspace - The chat's folder (for a file path).
 * @returns The tool's text and the ids of the new pictures.
 */
export async function exportImage(input: Record<string, unknown>, io: ImageToolIo, api: ExportApi, render: ExportRenderer, workspace?: string): Promise<{ output: string; assetIds?: string[] }> {
  const asked = Array.isArray(input.presets) ? input.presets : [];
  const ids = api.cleanPresetIds(asked);
  const customs = api.cleanCustomPresets(input.custom, ids.length);
  if (!asked.length && !customs.length) return { output: `Give presets (up to ${api.MAX_PRESETS}) or custom sizes {w, h, fit, format, quality}. Available: ${api.PRESETS.map((p) => `${p.id} (${p.en})`).join("; ")}.` };
  if (!ids.length && !customs.length) return { output: `No known preset in the list. Available: ${api.PRESETS.map((p) => p.id).join(", ")}.` };
  const bg = input.background === undefined ? "#ffffff" : String(input.background);
  if (!/^#[0-9a-f]{6}$/i.test(bg)) return { output: "background is a colour like #ffffff." };
  const ref = String(input.image ?? "").replace(/^\[?Attached:\s*/i, "").replace(/\]$/, "").trim();
  const src = ref ? await io.load(ref, workspace) : undefined;
  if (!src) return { output: `No picture at "${ref}". Give the id of a picture shown in the chat, or a file in this chat's folder.` };
  if (src.tooBig || src.data.length > ASSET_FILE_MAX) return { output: "The picture is too big to export (over 40 MB)." };
  const size = imageSize(src.data);
  if (!size) return { output: "Could not read the picture's size; it must be a PNG, JPEG or WebP." };
  if (size.width * size.height > MAX_TEXTURE_PIXELS * 4) return { output: `The picture is too big (${size.width} x ${size.height}).` };
  const made: string[] = [], lines: string[] = [];
  const own = input.qualities && typeof input.qualities === "object" ? (input.qualities as Record<string, unknown>) : {};
  const jobs = [...ids.map((id) => api.withQuality(api.presetById(id)!, Object.hasOwn(own, id) ? own[id] : undefined)), ...customs];
  for (const preset of jobs) {
    const id = preset.id;
    const plan = api.planExport(size.width, size.height, preset);
    let bytes: Uint8Array | undefined;
    try { bytes = await render(src.data, plan, preset, bg); } catch (err) { return { output: `Not exported: ${(err as Error).message}` }; }
    if (!bytes) return { output: "Not exported: the picture engine (sharp) is not available on this computer. Tell the user; the picture editor's Export sizes still works." };
    const base = src.parent ? versionMeta(src.parent, "export") : { version: 1, op: "export" };
    const asset = await io.save(bytes, api.mimeOf(preset.format), { ...base, preset: id, width: plan.w, height: plan.h, fileName: api.presetFileName(ref.replace(/^.*[\\/]/, ""), preset) });
    made.push(asset.id);
    lines.push(`${id}: ${plan.w} x ${plan.h} ${preset.format} (id: ${asset.id})`);
  }
  return { output: `Exported ${made.length} size(s) as new pictures; the original is kept.\n${lines.join("\n")}`, assetIds: made };
}

/** What the tool needs. */
export interface ExportImageDeps {
  /** Loads the editor's export module on the first call. */
  load: () => Promise<ExportApi>;
  render?: ExportRenderer;
}

/**
 * The tool.
 *
 * @param deps - The manager's services.
 * @param d - How to load the module (and a renderer; tests pass a fake).
 * @returns `export_image`.
 */
export function exportImageTool(deps: ConversationDeps, d: ExportImageDeps): AgentTool {
  const io = imageToolIo(deps, () => undefined);
  return {
    risk: "safe",
    spec: {
      name: "export_image",
      description: "Write a picture at ready-made sizes (social posts and stories, link previews, web sizes, app icons) as NEW pictures; each is cropped from the middle or padded as the preset says. The original is kept. Call with an empty presets list to see the choices.",
      inputSchema: {
        type: "object",
        properties: {
          image: { type: "string", description: "The picture: the id of a picture shown in the chat, or a file in this chat's folder." },
          presets: { type: "array", maxItems: 12, items: { type: "string" }, description: "Preset ids, e.g. square-1080, story-1080x1920, share-1200x630, web-1600, icon-512." },
          custom: { type: "array", maxItems: 4, items: { type: "object", properties: { w: { type: "number" }, h: { type: "number" }, fit: { type: "string", enum: ["cover", "contain", "max"] }, format: { type: "string", enum: ["png", "jpg", "webp"] }, quality: { type: "number" } }, required: ["w"] }, description: "Own sizes in pixels (1-8192): cover cuts from the middle, contain pads, max keeps the proportions with w as the longest side and never enlarges. Counts with presets (12 in all). Presets may then be empty." },
          qualities: { type: "object", additionalProperties: { type: "number" }, description: "Own quality 1-100 for a preset id (JPEG and WebP sizes), e.g. {\"web-1600\": 70}. Others keep their usual quality." },
          background: { type: "string", description: "JPEG background colour, #rrggbb (default #ffffff)." },
        },
        required: ["image"],
      },
    },
    run: async (input, ctx) => exportImage(input, io, await d.load(), d.render ?? sharpRenderer, ctx.workspace),
  };
}
