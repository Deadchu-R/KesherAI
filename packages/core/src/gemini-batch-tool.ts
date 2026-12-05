/**
 * The chat's `design_batch_status` tool (Roee, 5.12): how many design tasks wait for Gemini, how many were already copied
 * and per category, so "copy all my design tasks for Gemini" works from a chat. Read only: copying is a button (in the
 * card, on the Designs tab and on the phone), it acts directly with no model, and the clipboard is the page's. Its result
 * opens the "design-batch" surface (apps/web/src/pages/DesignBatch.tsx). The model reads counts and screen names only.
 */
import type { AgentTool } from "@kesher/agent";
import { designCategoryName } from "@kesher/shared";
import type { DesignBatchList } from "./design-batch.js";

/** The surface data kind the tool sets (the web side's `DESIGN_BATCH_KIND`). */
export const DESIGN_BATCH_KIND = "design-batch";

/**
 * The list as text for the model (English; the card shows the owner's language).
 *
 * @param l - What {@link DesignBatches.list} returned.
 */
export function designBatchText(l: DesignBatchList): string {
  if (!l.rows.length) return "No design task waits for Gemini.";
  const waiting = l.rows.filter((r) => r.state === "waiting" && !r.held).length;
  const asked = l.rows.filter((r) => r.state === "asked").length;
  const held = l.rows.filter((r) => r.held).length;
  return [
    `${l.rows.length} design task(s) in the Gemini queue: ${waiting} waiting, ${asked} already copied${held ? `, ${held} held back (private text)` : ""}.`,
    `By category: ${l.categories.map((c) => `${designCategoryName(c.id, false)} ${c.count}`).join(", ")}.`,
    "The card has the buttons: select all, per category or only the waiting, then Copy all for Gemini (split into copies when long).",
  ].join("\n");
}

/**
 * @param d - Where the list comes from (undefined while the service is not ready).
 * @returns `design_batch_status` (read only).
 */
export function designBatchTools(d: { list: () => Promise<DesignBatchList> | undefined; now?: () => number }): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "design_batch_status",
        description: "Shows the design tasks waiting for Gemini (Tasks › Designs): how many, how many were already copied, per category. Opens a card with the buttons to select (all, per category, only the waiting) and 'Copy all for Gemini' (one batch prompt, split into copies when long). Read only; copying is a button.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const list = await d.list();
        if (!list) return { output: "The design queue is not ready yet.", isError: true };
        return { output: designBatchText(list), surface: { kind: DESIGN_BATCH_KIND, data: { at: (d.now ?? Date.now)() } } };
      },
    },
  ];
}
