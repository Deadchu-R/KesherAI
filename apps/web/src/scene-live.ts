/** One frame of the live view, as it goes to the model. */
export type FrameSize = { w: number; h: number };

/**
 * The longest edge the frame is downscaled to before it is attached to the next model step
 * (S3: "the newest frame, at most 1024 px on the long edge, JPEG").
 */
export const FRAME_LONG_EDGE = 1024;

/**
 * The frame's size after downscaling: the long edge is {@link FRAME_LONG_EDGE}, the proportions are kept.
 *
 * @param w - The captured frame's width in pixels.
 * @param h - The captured frame's height in pixels.
 * @returns The size to send (`{ w: 0, h: 0 }` for an empty frame).
 */
export function frameDownscale(w: number, h: number): FrameSize {
  if (!(w > 0) || !(h > 0)) return { w: 0, h: 0 };
  const long = Math.max(w, h);
  if (long <= FRAME_LONG_EDGE) return { w: Math.round(w), h: Math.round(h) };
  const k = FRAME_LONG_EDGE / long;
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/**
 * A provider of the chat model (by its id's first half, e.g. `anthropic/claude-…`), so the frame's cost can be
 * estimated the way that provider counts image tokens.
 *
 * @param modelId - A global model id, or "" when the chat has none.
 * @returns `"anthropic"`, `"gemini"`, `"openai"` or `"other"`.
 */
export function tokenProvider(modelId: string): "anthropic" | "gemini" | "openai" | "other" {
  const p = (modelId.includes("/") ? modelId.slice(0, modelId.indexOf("/")) : modelId).toLowerCase();
  if (p.includes("anthropic") || p.includes("claude")) return "anthropic";
  if (p.includes("gemini") || p.includes("google")) return "gemini";
  if (p.includes("openai") || p.includes("gpt")) return "openai";
  return "other";
}

/**
 * The estimated image tokens one frame of `size` costs on `provider` (docs/research/r-20261129-04.md):
 * Anthropic ≈ width×height/750 (long edge ≤ 2,576, fine here), Gemini 258 per 768 px tile (a flat 258 at ≤ 384 px),
 * OpenAI 32 px patches with detail `high` (one token per patch, at most 2,500; a side over 2,048 px is resized).
 *
 * @param provider - The provider kind from {@link tokenProvider}.
 * @param size - The frame's size after downscaling.
 * @returns The tokens for one frame (0 for an unknown provider).
 */
export function imageTokens(provider: "anthropic" | "gemini" | "openai" | "other", size: FrameSize): number {
  const { w, h } = size;
  if (!(w > 0) || !(h > 0)) return 0;
  if (provider === "anthropic") return Math.ceil((w * h) / 750);
  if (provider === "gemini") {
    if (w <= 384 && h <= 384) return 258;
    return 258 * Math.ceil(w / 768) * Math.ceil(h / 768);
  }
  if (provider === "openai") {
    const side = Math.min(2048, Math.max(w, h));
    const k = side / Math.max(w, h);
    const pw = Math.max(1, Math.round(w * k));
    const ph = Math.max(1, Math.round(h * k));
    return Math.min(2500, Math.ceil(pw / 32) * Math.ceil(ph / 32));
  }
  return 0;
}

/** Whether the model lives on this computer (and a frame costs nothing). */
export const isLocalLocation = (location: string): boolean => location === "local" || location === "server";

/**
 * The "live view" switch's default: on on the desktop, off on the phone (its frames travel over the network, so it
 * waits for the measurement in S5).
 *
 * @param device - `"desktop"` or `"phone"`.
 * @returns The switch's default position.
 */
export function liveViewDefault(device: "desktop" | "phone"): boolean {
  return device === "desktop";
}

/**
 * The "model sees the view" switch's default: on for a model on this computer (a frame is free), off for a cloud
 * model (its tokens are paid).
 *
 * @param location - The model's {@link ModelLocation}: `"local"`, `"server"` or `"cloud"`.
 * @returns The switch's default position.
 */
export function modelSeesDefault(location: string): boolean {
  return isLocalLocation(location);
}

/**
 * How many images one model step that changed the scene sends (S4, the per-step image budget): by default only the
 * frame taken AFTER the step (one image), and a "before + after" pair only when the user turned that on (two
 * images). The caller then logs the count and the step's {@link imageTokens} estimate.
 *
 * @param pair - The user's "before + after" switch.
 * @param hasBefore - Whether the frame kept from the last send (the step's before-frame) exists.
 * @returns The images this step sends: 2 with the switch on and a before-frame, else 1.
 */
export function stepBudget(pair: boolean, hasBefore: boolean): number {
  return pair && hasBefore ? 2 : 1;
}

/**
 * S4's per-step token estimate: the frame's own estimate ({@link imageTokens}) times how many frames the step sent
 * ({@link stepBudget} — one by default, a before + after pair when the switch is on).
 *
 * @param provider - The chat's model provider.
 * @param size - One frame's size after downscaling ({@link frameDownscale}).
 * @param images - How many frames this step sent to the model.
 * @returns The estimated tokens (0 for an unknown provider or an empty frame).
 */
export function stepTokens(provider: "anthropic" | "gemini" | "openai" | "other", size: FrameSize, images: number): number {
  return imageTokens(provider, size) * Math.max(0, images);
}

/**
 * S4's per-step log line: how many frames went to the model, the budget they came from, and their token estimate
 * (the pane's note under the switches).
 *
 * @param images - How many frames this step sent.
 * @param tokens - The step's estimated tokens ({@link stepTokens}).
 * @param budget - The step's budget ({@link stepBudget}).
 * @returns Hebrew and English text (both empty when the step sent no frame).
 */
export function stepLog(images: number, tokens: number, budget: number): { he: string; en: string } {
  if (images <= 0) return { he: "", en: "" };
  const costHe = tokens > 0 ? `, ≈${tokens.toLocaleString("he-IL")} טוקנים` : "";
  const costEn = tokens > 0 ? `, ≈${tokens.toLocaleString("en-US")} tokens` : "";
  return {
    he: `השלב האחרון שלח ${images} תמונות (תקציב ${budget})${costHe}`,
    en: `The last step sent ${images} image(s) (budget ${budget})${costEn}`,
  };
}

/**
 * One line for the switch: the frame's cost per model step, next to it.
 *
 * @param provider - The provider kind from {@link tokenProvider}.
 * @param tokens - The frame's estimated tokens ({@link imageTokens}).
 * @returns Hebrew and English text.
 */
export function imageCostText(provider: "anthropic" | "gemini" | "openai" | "other", tokens: number): { he: string; en: string } {
  if (provider === "other") return { he: "", en: "" };
  return { he: `כ-${tokens.toLocaleString("he-IL")} טוקנים לתמונה`, en: `≈${tokens.toLocaleString("en-US")} tokens per frame` };
}
