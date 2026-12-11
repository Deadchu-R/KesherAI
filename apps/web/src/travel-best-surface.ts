/**
 * The chat surface of "best option" (`travel_best_option`): a card in the message and the panel with the ranked trips
 * (TravelBest.tsx `TravelBestCard` / `TravelBestPanel`, the same cards as the Travel page's Best option; logic in
 * travel-best.ts). Only the registry's reader lives here, so the chat page loads nothing of it until a ranking is shown.
 */
import type { ResultExtra } from "./surfaces";
import { BEST_DATA_KIND } from "./surface-files";
import { parseBest } from "./travel-best";

/** The surface data kind the tool sets (defined in surface-files.ts for the small surface index). */
export { BEST_DATA_KIND };

/**
 * The item of a `travel_best_option` step.
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step worked.
 * @param extra - The step's surface data.
 * @returns The item, or undefined when the step is not a ranking of at least two trips.
 */
export function bestFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "travel_best_option" || !ok || extra?.surface?.kind !== BEST_DATA_KIND) return undefined;
  const d = parseBest(extra.surface.data);
  if (!d || d.options.length < 2) return undefined;
  const ids = d.options.map((o) => `${o.to}${o.depart}${o.return ?? ""}`).sort().join("-");
  return { kind: BEST_DATA_KIND, id: `best-${ids}`.slice(0, 80), title: `Best of ${d.options.length}`, data: JSON.stringify(d) };
}
