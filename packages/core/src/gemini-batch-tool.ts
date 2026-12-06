/**
 * The chat's `gemini_batch_status` tool (Roee, 5.12): how many tasks wait for Gemini (design, research, Deep Research, Gemini
 * code), how many were already copied, per kind and per category, so "copy my tasks for Gemini" works from a chat. Read only: copying is a button (in the
 * card, on the Designs tab and on the phone), it acts directly with no model, and the clipboard is the page's. Its result
 * opens the "gemini-batch" surface (apps/web/src/pages/GeminiBatch.tsx). The model reads counts and screen names only.
 */
import type { AgentTool } from "@kesher/agent";
import { batchCategoryName } from "@kesher/shared";
import type { GeminiBatchList } from "./gemini-batch.js";

/** The surface data kind the tool sets (the web side's `GEMINI_BATCH_KIND`). */
export const GEMINI_BATCH_KIND = "gemini-batch";

/**
 * The list as text for the model (English; the card shows the owner's language).
 *
 * @param l - What {@link GeminiBatches.list} returned.
 */
export function geminiBatchText(l: GeminiBatchList): string {
  if (!l.rows.length) return `Nothing waits for Gemini (${l.used} of ${l.limits.maxInFlight} slots used).`;
  const waiting = l.rows.filter((r) => r.state === "waiting" && !r.held).length;
  const inProgress = l.rows.filter((r) => r.state === "sent").length;
  const held = l.rows.filter((r) => r.held).length;
  const awaiting = l.rows.filter((r) => r.state === "sent" && r.claim === "unconfirmed").length;
  return [
    `${l.rows.length} task(s) for Gemini: ${waiting} waiting, ${inProgress} in progress at Gemini (${inProgress - awaiting} claimed by Gemini, ${awaiting} copied and awaiting its claim; ${l.used} of ${l.limits.maxInFlight} slots used)${held ? `, ${held} held back (private text)` : ""}.`,
    `By kind: ${Object.entries(l.kinds).map(([k, n]) => `${k} ${n}`).join(", ")}.`,
    `By category: ${l.categories.map((c) => `${batchCategoryName(c.id, false)} ${c.count}`).join(", ")}.`,
    "The card fills the next copy by itself in priority order (the owner may move items up or down), and Copy for Gemini copies it; Gemini then claims the tasks it takes through its connector. Picking by hand stays optional; items in progress have Mark done, Return to waiting and Copy again (split into copies when long).",
  ].join("\n");
}

/**
 * @param d - Where the list comes from (undefined while the service is not ready).
 * @returns `gemini_batch_status` (read only).
 */
export function geminiBatchTools(d: { list: () => Promise<GeminiBatchList> | undefined; now?: () => number }): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "gemini_batch_status",
        description: "Shows what can go to Gemini in one batch (design tasks, research, Deep Research, Gemini code tasks): how many, how many were already copied, per kind and category. Opens a card with the buttons to select (all, per kind, per category, only the waiting) and 'Copy many for Gemini' (one batch prompt, split into copies when long). Read only; copying is a button.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const list = await d.list();
        if (!list) return { output: "The design queue is not ready yet.", isError: true };
        return { output: geminiBatchText(list), surface: { kind: GEMINI_BATCH_KIND, data: { at: (d.now ?? Date.now)() } } };
      },
    },
  ];
}
