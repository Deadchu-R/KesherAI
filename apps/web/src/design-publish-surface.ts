/**
 * The Designs tab's publish folder as a chat surface (Roee, 4.12): the `design_publish_status` chat tool's result opens
 * a read-only status card in the message (the folder, whether it can be written to, the approved designs waiting and the
 * last batch). The card reads live from the PC (`GET /api/design-proposals/publish-folder`); the tool's result only
 * names when it was read. No React and no network here, so it is tested on its own.
 */
import type { ResultExtra } from "./surfaces";

/** The surface data kind the `design_publish_status` chat tool sets. */
export const DESIGN_PUBLISH_KIND = "design-publish";

/**
 * The item a `design_publish_status` or `design_drive_retry` step opens.
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step succeeded.
 * @param extra - The step's surface data (`{ kind: "design-publish", data: { at } }`).
 * @returns The item, or undefined when the step is not one.
 */
export function designPublishFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if ((tool !== "design_publish_status" && tool !== "design_drive_retry") || !ok || extra?.surface?.kind !== DESIGN_PUBLISH_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  return at === undefined ? undefined : { kind: DESIGN_PUBLISH_KIND, id: `design-publish-${at}`, title: "Publish folder", data: JSON.stringify({ at }) };
}
