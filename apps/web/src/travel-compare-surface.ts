/**
 * The chat surface of the saved-options comparison (`travel_compare`, design board TravelCompareInChat): a card in the
 * message and the panel with the side-by-side table (TravelCompare.tsx; logic in travel-saved.ts). Only the registry
 * entry lives here, so the chat page loads nothing of it until a comparison is shown.
 */
import type { ResultExtra } from "./surfaces";

import { COMPARE_DATA_KIND } from "./surface-files";

/** The surface data kind the tool sets (defined in surface-files.ts for the small surface index). */
export { COMPARE_DATA_KIND };

/**
 * The item of a `travel_compare` step.
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step worked.
 * @param extra - The step's surface data.
 * @returns The item, or undefined when the step is not a comparison.
 */
export function compareFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "travel_compare" || !ok || extra?.surface?.kind !== COMPARE_DATA_KIND) return undefined;
  const items = (extra.surface.data as { items?: unknown } | null)?.items;
  if (!Array.isArray(items) || items.length < 2) return undefined;
  const ids = items.map((x) => String((x as { id?: unknown })?.id ?? "")).join("-");
  return { kind: COMPARE_DATA_KIND, id: `cmp-${ids}`.slice(0, 80), title: `Compare ${items.length}`, data: JSON.stringify(items) };
}
