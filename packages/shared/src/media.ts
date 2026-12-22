import { z } from "zod";

/** Body of `POST /api/images`. */
export const ImageRequestSchema = z.object({
  /** Global model id of an `image` model, e.g. `comfyui/flux1-dev.safetensors`. */
  modelId: z.string(),
  prompt: z.string().min(1),
  negativePrompt: z.string().optional(),
  width: z.number().int().min(64).max(4096).default(1024),
  height: z.number().int().min(64).max(4096).default(1024),
  steps: z.number().int().min(1).max(200).default(20),
  /** Omit for a random seed. */
  seed: z.number().int().nonnegative().optional(),
  /** Start from this picture (PNG, base64): image to image. */
  initImage: z.string().max(40_000_000).optional(),
  /** With `initImage`: white where to paint, black where to keep (PNG, base64): inpainting. */
  mask: z.string().max(40_000_000).optional(),
  /** With `initImage`: how much to change it, 0–1 (default 0.75). */
  strength: z.number().min(0).max(1).optional(),
});

/** Body of `POST /api/images`; see {@link ImageRequestSchema}. */
export type ImageRequest = z.infer<typeof ImageRequestSchema>;

/** Kinds of file the Asset Store keeps. */
export type AssetKind = "image" | "video" | "audio" | "text" | "file";

/**
 * A generated or imported file. Every model output becomes an asset, so any
 * other model (or a Pipeline node) can take it as input by id.
 */
export interface Asset {
  /** Random id; the file is served at `/api/assets/<id>`. */
  id: string;
  kind: AssetKind;
  /** MIME type, e.g. `image/png`. */
  mimeType: string;
  /** ISO timestamp. */
  createdAt: string;
  /** The model that produced it, if any. */
  sourceModelId?: string;
  /** Free-form metadata such as the prompt and seed. */
  meta?: Record<string, unknown>;
  /**
   * Provenance and safety signals attached by the provider or local engine.
   * - `synthId`: true when the media carries a SynthID watermark (image/audio/video).
   * - `c2pa`: true when a C2PA manifest is embedded or sidecarred.
   * - `safetyBlocked`: true when the request was refused by a safety filter (distinct from 403 auth).
   * - `safetyReason`: short provider-supplied reason for a safety block (e.g. "csam", "violence").
   */
  provenance?: {
    synthId?: boolean;
    c2pa?: boolean;
    safetyBlocked?: boolean;
    safetyReason?: string;
  };
}

/** One version of a generated song in the sound workspace's track list. */
export interface SoundTrackVersion {
  assetId: string;
  /** Model id, e.g. `comfyui/ace-step-1.5`. */
  model: string;
  /** Short model name for display, e.g. `ACE-Step 1.5`. */
  modelLabel: string;
  /** Export format taken from the MIME type (`mp3`, `wav`, `flac`, `ogg`). */
  format: string;
  title?: string;
  createdAt: string;
}

const SOUND_MODEL_LABELS: Array<[RegExp, string]> = [
  [/ace-step-1\.5-xl/i, "ACE-Step 1.5 XL"],
  [/ace-step-1\.5/i, "ACE-Step 1.5"],
  [/ace-step/i, "ACE-Step v1"],
  [/ace-?music.*flash|flash/i, "ACE Music v1 Flash"],
];

/**
 * The audio versions among `assets`, newest first, with model metadata and export format, so two models
 * (Flash and ACE-Step 1.5) can be listed and compared side by side for the same prompt.
 */
export function soundTrackVersions(assets: readonly Asset[]): SoundTrackVersion[] {
  return assets
    .filter((a) => a.kind === "audio")
    .map((a): SoundTrackVersion => {
      const model = a.sourceModelId ?? "unknown";
      const title = typeof a.meta?.title === "string" ? a.meta.title : undefined;
      const ext = a.mimeType === "audio/mpeg" ? "mp3" : (a.mimeType.split("/")[1] ?? "bin").replace(/^x-/, "").replace(/[^a-z0-9]/gi, "");
      return {
        assetId: a.id,
        model,
        modelLabel: SOUND_MODEL_LABELS.find(([re]) => re.test(model))?.[1] ?? model,
        format: ext,
        ...(title ? { title } : {}),
        createdAt: a.createdAt,
      };
    })
    .sort((x, y) => y.createdAt.localeCompare(x.createdAt));
}
