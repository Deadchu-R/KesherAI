/**
 * The chat's `design_canvas_status` tool (Roee, 7.12): how many design proposals wait for a decision or to be
 * published, by category. Read only: the decisions are the canvas's own buttons (Approve / Reject / Publish to folder,
 * apps/web/src/pages/DesignCanvas.tsx), which act directly without the model. Its result opens the "design-canvas"
 * surface: the canvas as a card in the message, and as the side panel or full screen.
 */
import { canvasArtboards, canvasCategories, safeCanvasProposals } from "@kesher/shared";
import type { AgentTool } from "@kesher/agent";
import type { DesignProposals } from "./design-proposals.js";

/** The surface data kind the tool sets (the web side's `DESIGN_CANVAS_KIND`). */
export const DESIGN_CANVAS_KIND = "design-canvas";

/**
 * The counts as text for the model (English; the card shows the owner's language). Titles and screens are data from
 * designers, so only counts and category names go to the model.
 *
 * @param raw - The proposals (any shape: read safely).
 */
export function designCanvasText(raw: unknown): string {
  const list = safeCanvasProposals(raw);
  const cats = canvasCategories(list);
  if (!cats.length) return "The design canvas is empty: no design waits for a decision or to be published.";
  const lines = cats.slice(0, 20).map((c) => {
    const boards = canvasArtboards(list, c.name);
    const approved = boards.filter((b) => b.p.state === "accepted").length;
    return `- ${(c.name || "General").replace(/[\r\n]+/g, " ").slice(0, 40)}: ${c.waiting} waiting for a decision, ${approved} approved, ${c.count} on the canvas.`;
  });
  return ["Design canvas by category (the owner decides with the canvas's buttons; nothing to do in the chat):", ...lines].join("\n");
}

/**
 * @param d - Where the proposals come from (undefined while the design store is not ready).
 * @returns `design_canvas_status` (read only).
 */
export function designCanvasTools(d: { store: () => Pick<DesignProposals, "list"> | undefined; now?: () => number }): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "design_canvas_status",
        description: "Shows the design approvals canvas: the design proposals by category as artboards (phone and desktop pictures) with Approve / Reject / Publish to folder buttons the owner presses himself. Returns counts per category. Read only.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const store = d.store();
        if (!store) return { output: "The design store is not ready yet.", isError: true };
        const at = (d.now ?? Date.now)();
        return { output: designCanvasText(await store.list()), surface: { kind: DESIGN_CANVAS_KIND, data: { at } } };
      },
    },
  ];
}
