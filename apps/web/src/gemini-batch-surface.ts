/**
 * "Copy all for Gemini" as a chat surface (Roee, 5.12): the `gemini_batch_status` chat tool's result opens the same
 * selection and copy buttons inside the message. The card reads live from the PC (`GET /api/gemini-batch`) and copies
 * through the page's own buttons, so the tool's result only names when it was read. No React and no network here.
 */
import type { ResultExtra } from "./surfaces";

/** The surface data kind the `gemini_batch_status` chat tool sets. */
export const GEMINI_BATCH_KIND = "gemini-batch";

/**
 * The item a `gemini_batch_status` step opens.
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step succeeded.
 * @param extra - The step's surface data (`{ kind: "gemini-batch", data: { at } }`).
 * @returns The item, or undefined when the step is not one.
 */
export function geminiBatchFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "gemini_batch_status" || !ok || extra?.surface?.kind !== GEMINI_BATCH_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  return at === undefined ? undefined : { kind: GEMINI_BATCH_KIND, id: `gemini-batch-${at}`, title: "Copy many for Gemini", data: JSON.stringify({ at }) };
}
