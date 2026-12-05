/**
 * "Copy all for Gemini" as a chat surface (Roee, 5.12): the `design_batch_status` chat tool's result opens the same
 * selection and copy buttons inside the message. The card reads live from the PC (`GET /api/design-batch`) and copies
 * through the page's own buttons, so the tool's result only names when it was read. No React and no network here.
 */
import type { ResultExtra } from "./surfaces";

/** The surface data kind the `design_batch_status` chat tool sets. */
export const DESIGN_BATCH_KIND = "design-batch";

/**
 * The item a `design_batch_status` step opens.
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step succeeded.
 * @param extra - The step's surface data (`{ kind: "design-batch", data: { at } }`).
 * @returns The item, or undefined when the step is not one.
 */
export function designBatchFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "design_batch_status" || !ok || extra?.surface?.kind !== DESIGN_BATCH_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  return at === undefined ? undefined : { kind: DESIGN_BATCH_KIND, id: `design-batch-${at}`, title: "Copy designs for Gemini", data: JSON.stringify({ at }) };
}
