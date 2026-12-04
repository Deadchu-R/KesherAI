/**
 * The lead chat as a chat surface (Roee, 2.12; LEAD_CHAT.md "Surface registration"): the `lead_status` chat tool's
 * result opens a card in the message (the panel's counts and the approvals with Approve / Deny) and a side panel that
 * is the lead chat's live part (pages/LeadSurface.tsx). The data is live from the PC (lead-live.ts), the tool's result
 * only names when it was read. No React and no network here, so it is tested on its own.
 */
import type { ResultExtra } from "./surfaces";

/** The surface data kind the `lead_status` chat tool sets. */
export const LEAD_DATA_KIND = "lead-status";

/**
 * The item a `lead_status` step opens.
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step succeeded.
 * @param extra - The step's surface data (`{ kind: "lead-status", data: { at } }`).
 * @returns The item, or undefined when the step is not one.
 */
export function leadFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "lead_status" || !ok || extra?.surface?.kind !== LEAD_DATA_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  return at === undefined ? undefined : { kind: LEAD_DATA_KIND, id: `lead-${at}`, title: "Lead chat", data: JSON.stringify({ at }) };
}
