/**
 * Free-Tier Safe Mode (r-20261214-75): when a connection sets `options.freeTierSafeMode`, only models the
 * provider's free tier serves are used, and paid-only features are stripped before the request is sent.
 *
 * - Paid-only models: Gemini 3+/4 (the `gemini-3` / `gemini-4` families, and any `gemini-*-pro` / `gemini-*-ultra`
 *   name) and any model whose name carries a paid marker (`-pro`, `-ultra`, `-paid`, `-plus`, `-max`, `-turbo`).
 *   `preview` alone is NOT paid-only: free-tier Flash previews (`gemini-2.5-flash-preview`, `gemini-3-flash-preview`)
 *   are served by the free tier, so they stay.
 * - Grounding: Gemini 3+/4 models take `google_search` / `google_maps` tool declarations only on a paid key, so
 *   those declarations are dropped from the request when the model is Gemini 3+/4 (or any model, when the
 *   connection is a Gemini one and the mode is on — the free tier's grounding is the native search, not these).
 * - Batch / Flex: batch endpoints are paid-only, so a safe-mode connection gets no batch adapter.
 *
 * Pure functions over model ids and tool names: the provider filters before dispatch, the batch lookup skips
 * safe-mode connections. No network, no state.
 */

/** Whether a model id is a Gemini 3+ or 4 model (the families whose grounding tools are paid-only). */
export function isGemini3Plus(modelId: string): boolean {
  return /^gemini-(3|4)(?:[-.]|$)/i.test(modelId);
}

/** Whether a model id is paid-only under Free-Tier Safe Mode. */
export function isPaidOnlyModel(modelId: string): boolean {
  const id = modelId.toLowerCase();
  if (isGemini3Plus(id)) return true;
  // Gemini Pro / Ultra families are paid-only; Flash (incl. preview) is free.
  if (/(^|[-/])gemini-[\d.]+-(pro|ultra)(?:[-.]|$)/.test(id)) return true;
  return /(^|[-/])(pro|ultra|paid|plus|max|turbo)(?:[-.]|$)/.test(id) && !/(^|[-/])flash/.test(id);
}

/** Tool names that are paid-only on Gemini 3+/4 (Google Search / Maps grounding declarations). */
export const PAID_GROUNDING_TOOLS = new Set(["google_search", "google_maps"]);

/**
 * Whether a tool declaration is a paid-only grounding tool for this model.
 *
 * @param toolName - The tool's name as declared in the request.
 * @param modelId - The provider's own model id.
 * @returns True when the declaration must be stripped before dispatch.
 */
export function isPaidGroundingTool(toolName: string, modelId: string): boolean {
  return PAID_GROUNDING_TOOLS.has(toolName.toLowerCase()) && isGemini3Plus(modelId);
}

/**
 * The tools that survive Free-Tier Safe Mode for a model: paid-only grounding declarations are removed.
 *
 * @param tools - The tools the caller wants to send.
 * @param modelId - The provider's own model id.
 * @returns The tools to send (the same array when nothing is stripped).
 */
export function filterToolsForFreeTier<T extends { name: string }>(tools: readonly T[], modelId: string): T[] {
  if (!tools.some((t) => isPaidGroundingTool(t.name, modelId))) return tools as T[];
  return tools.filter((t) => !isPaidGroundingTool(t.name, modelId));
}

/**
 * Whether a connection's options turn Free-Tier Safe Mode on.
 *
 * @param options - The connection's `options` record (may be undefined).
 * @returns True only when `freeTierSafeMode` is exactly `true`.
 */
export function freeTierSafeModeOn(options: Record<string, unknown> | undefined): boolean {
  return options?.freeTierSafeMode === true;
}
