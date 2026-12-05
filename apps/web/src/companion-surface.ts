/**
 * Kesher Companion as a chat surface (Roee 1.12): the `companion_status` chat tool's result opens a card in the message
 * (the Companion's state in one line, Open) and a side panel with the page's buttons (pages/CompanionPage.tsx). The data
 * is live from the PC (`/api/companion/*`, which also works from the phone); the tool's result only names when it was
 * read. No React and no network here, so it is tested on its own.
 */
import type { ResultExtra } from "./surfaces";

/** The surface data kind the `companion_status` chat tool sets. */
export const COMPANION_DATA_KIND = "companion";

/**
 * The item a `companion_status` step opens.
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step succeeded.
 * @param extra - The step's surface data (`{ kind: "companion", data: { at } }`).
 * @returns The item, or undefined when the step is not one.
 */
export function companionFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "companion_status" || !ok || extra?.surface?.kind !== COMPANION_DATA_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  return at === undefined ? undefined : { kind: COMPANION_DATA_KIND, id: `companion-${at}`, title: "Kesher Companion", data: JSON.stringify({ at }) };
}
