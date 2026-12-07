/**
 * The Designs approvals canvas as a chat surface (Roee, 7.12): the `design_canvas_status` chat tool's result opens the
 * canvas as a card in the message (short) and as the side panel or full screen (pages/DesignCanvas.tsx). The canvas
 * reads live from the PC and its buttons act directly; the tool's result only names when it was read. No React and no
 * network here, so it is tested on its own.
 */
import type { ResultExtra } from "./surfaces";

/** The surface data kind the `design_canvas_status` chat tool sets. */
export const DESIGN_CANVAS_KIND = "design-canvas";

/**
 * The item a `design_canvas_status` step opens.
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step succeeded.
 * @param extra - The step's surface data (`{ kind: "design-canvas", data: { at } }`).
 * @returns The item, or undefined when the step is not one.
 */
export function designCanvasFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "design_canvas_status" || !ok || extra?.surface?.kind !== DESIGN_CANVAS_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  return at === undefined ? undefined : { kind: DESIGN_CANVAS_KIND, id: `design-canvas-${at}`, title: "Design canvas", data: JSON.stringify({ at }) };
}
