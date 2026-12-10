/**
 * The `refine_edge` chat tool: cleans the soft edge of a cut-out picture (for example after remove_background) with the
 * picture editor's Refine edge (plugins/image-editor/ui/refine.js, loaded while that plugin is active): the edge is snapped
 * to the real edge in the picture, can be moved in or out and hardened, and background colour is wiped from the rim. The
 * result is a NEW picture version; the original is never changed. No model; `sharp` loads only when the tool is used.
 */
import type { AgentTool } from "@kesher/agent";
import type { ConversationDeps } from "./conversation-deps.js";
import { imageToolIo, type ImageToolIo } from "./image-tools.js";
import { imageSize, versionMeta } from "./image-ops.js";
import { sharpCodec, type PixelCodec } from "./texture-tools.js";

/** The part of the editor's refine module this tool uses (a plain browser module, so it has no types of its own). */
export interface RefineApi {
  MAX_RADIUS: number;
  refineEdge(data: Uint8ClampedArray, w: number, h: number, o: Record<string, unknown>): number;
  /** Refine brush: only where a stroke passed (returns the stroke's box with its new bytes, or null). */
  refineBrush?(base: Uint8ClampedArray, w: number, h: number, points: Array<{ x: number; y: number }>, o: Record<string, unknown>): { x0: number; y0: number; w: number; h: number; data: Uint8ClampedArray; changed: number } | null;
}

/** Most points of a brush stroke the tool takes. */
export const MAX_BRUSH_POINTS = 2000;

/**
 * Reads the tool's `brush` input: `{ points: [[x, y], ...] in pixels, size?: diameter in pixels, hardness?: 0-1 }`.
 *
 * @param v - The untrusted input.
 * @returns The stroke, or a message saying what is wrong.
 */
export function parseBrush(v: unknown): { points: Array<{ x: number; y: number }>; size: number; hardness: number } | string {
  if (!v || typeof v !== "object") return "brush is an object: { points: [[x, y], ...], size, hardness }.";
  const b = v as Record<string, unknown>;
  if (!Array.isArray(b.points) || !b.points.length || b.points.length > MAX_BRUSH_POINTS) return `brush.points is a list of 1 to ${MAX_BRUSH_POINTS} [x, y] points in pixels.`;
  const points: Array<{ x: number; y: number }> = [];
  for (const p of b.points) {
    if (!Array.isArray(p) || p.length < 2 || !Number.isFinite(Number(p[0])) || !Number.isFinite(Number(p[1]))) return "Every brush point is [x, y] in pixels.";
    points.push({ x: Number(p[0]), y: Number(p[1]) });
  }
  const size = b.size === undefined ? 40 : Number(b.size), hardness = b.hardness === undefined ? 0.5 : Number(b.hardness);
  if (!Number.isFinite(size) || size < 2 || size > 800) return "brush.size is a number from 2 to 800 pixels.";
  if (!Number.isFinite(hardness) || hardness < 0 || hardness > 1) return "brush.hardness is a number from 0 to 1.";
  return { points, size, hardness };
}

/** The one line the model gets when the tool is offered. */
export const REFINE_EDGE_NOTE = "refine_edge cleans the soft or jagged edge of a cut-out picture with transparency (radius, detail, shift, contrast, decontaminate; optionally only where a brush stroke passed) and saves a new picture; the user can do the same in the picture editor (Layer > Refine edge).";
const ASSET_FILE_MAX = 40 * 1024 * 1024;
/** Most pixels one call works (the guided filter keeps several float copies). */
export const MAX_REFINE_PIXELS = 12_000_000;

/**
 * Runs one refinement.
 *
 * @param input - The model's input (untrusted): `image`, and optional `radius` (1-64), `detail` (0-1), `shift` (-1..1), `contrast` (0-1), `decontaminate`.
 * @param io - Loading and saving ({@link imageToolIo}).
 * @param api - The editor's refine module.
 * @param codec - Decoding and encoding.
 * @param workspace - The chat's folder (for a file path).
 * @returns The tool's text and the id of the new version.
 */
export async function refineEdge(input: Record<string, unknown>, io: ImageToolIo, api: RefineApi, codec: PixelCodec, workspace?: string): Promise<{ output: string; assetIds?: string[] }> {
  const ranges: Array<[string, number, number]> = [["radius", 1, api.MAX_RADIUS], ["detail", 0, 1], ["shift", -1, 1], ["contrast", 0, 1]];
  const opts: Record<string, unknown> = {};
  for (const [k, lo, hi] of ranges) {
    if (input[k] === undefined) continue;
    const v = Number(input[k]);
    if (!Number.isFinite(v) || v < lo || v > hi) return { output: `${k} is a number from ${lo} to ${hi}.` };
    opts[k] = v;
  }
  if (input.decontaminate !== undefined) opts.decontaminate = input.decontaminate !== false;
  const brush = input.brush === undefined ? undefined : parseBrush(input.brush);
  if (typeof brush === "string") return { output: brush };
  if (brush && !api.refineBrush) return { output: "The refine brush is not available in this version of the picture editor." };
  const ref = String(input.image ?? "").replace(/^\[?Attached:\s*/i, "").replace(/\]$/, "").trim();
  const src = ref ? await io.load(ref, workspace) : undefined;
  if (!src) return { output: `No picture at "${ref}". Give the id of a picture shown in the chat, or a file in this chat's folder.` };
  if (src.tooBig || src.data.length > ASSET_FILE_MAX) return { output: "The picture is too big to refine (over 40 MB)." };
  const size = imageSize(src.data);
  if (size && size.width * size.height > MAX_REFINE_PIXELS) return { output: `The picture is too big (${size.width} x ${size.height}); the most is about 12 megapixels.` };
  let png: Uint8Array | undefined;
  let changed = 0;
  try {
    const px = await codec.decode(src.data);
    if (!px) return { output: "Not refined: the picture engine (sharp) is not available on this computer. Tell the user; the picture editor's Refine edge still works." };
    if (px.width * px.height > MAX_REFINE_PIXELS) return { output: "The picture is too big; the most is about 12 megapixels." };
    if (brush) {
      const r = api.refineBrush!(px.data, px.width, px.height, brush.points, { ...opts, size: brush.size, hardness: brush.hardness });
      if (!r) return { output: "The brush stroke is outside the picture." };
      for (let y = 0; y < r.h; y++) px.data.set(r.data.subarray(y * r.w * 4, (y + 1) * r.w * 4), ((r.y0 + y) * px.width + r.x0) * 4);
      changed = r.changed;
    } else changed = api.refineEdge(px.data, px.width, px.height, opts);
    if (!changed) return { output: "Nothing changed: the picture has no soft edge to refine (it needs transparency, for example a cut-out)." };
    png = await codec.encode(px.data, px.width, px.height);
  } catch (err) {
    return { output: `Not refined: ${(err as Error).message}` };
  }
  if (!png) return { output: "Not refined: the picture engine (sharp) is not available on this computer." };
  const meta = { ...(src.parent ? versionMeta(src.parent, "refine") : { version: 1, op: "refine" }), pixels: changed };
  const asset = await io.save(png, "image/png", meta);
  return { output: `Refined the edge (${changed} pixels changed) as a new version; the original is kept. The user can see it (id: ${asset.id}).`, assetIds: [asset.id] };
}

/** What the tool needs. */
export interface RefineEdgeDeps {
  /** Loads the editor's refine module on the first call. */
  load: () => Promise<RefineApi>;
  codec?: PixelCodec;
}

/**
 * The tool.
 *
 * @param deps - The manager's services.
 * @param d - How to load the module (and a codec, tests pass a fake).
 * @returns `refine_edge`.
 */
export function refineEdgeTool(deps: ConversationDeps, d: RefineEdgeDeps): AgentTool {
  const io = imageToolIo(deps, () => undefined);
  return {
    risk: "safe",
    spec: {
      name: "refine_edge",
      description: "Clean the edge of a cut-out picture (one with transparency, such as the result of remove_background): snaps the soft or jagged edge to the real edge, optionally moves it in or out or makes it harder, and removes old background colour from the rim. Saves a NEW picture; the original is kept.",
      inputSchema: {
        type: "object",
        properties: {
          image: { type: "string", description: "The picture: the id of a picture shown in the chat, or a file in this chat's folder." },
          radius: { type: "number", description: "How far from the edge to look, 1-64 pixels (default 6)." },
          detail: { type: "number", description: "0-1: 1 follows every edge of the picture, 0 is smoother (default 0.7)." },
          shift: { type: "number", description: "-1 to 1: negative takes the edge in (removes a fringe), positive lets it out (default 0)." },
          contrast: { type: "number", description: "0-1: a harder edge (default 0.3)." },
          decontaminate: { type: "boolean", description: "Replace the rim's colour by the nearby solid colour (default true)." },
          brush: { type: "object", description: "Refine only where a brush stroke passed (the picture editor's Refine brush): points are [x, y] in picture pixels (a tap is one point), size is the brush diameter in pixels (2-800, default 40), hardness 0-1 (default 0.5). Leave out to refine the whole edge.", properties: { points: { type: "array", items: { type: "array", items: { type: "number" } } }, size: { type: "number" }, hardness: { type: "number" } }, required: ["points"] },
        },
        required: ["image"],
      },
    },
    run: async (input, ctx) => refineEdge(input, io, await d.load(), d.codec ?? sharpCodec, ctx.workspace),
  };
}
