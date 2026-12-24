/**
 * The chat's `figma_comments` tool: it only opens the comments card (apps/web FigmaCommentsSurface.tsx). The card reads
 * the comments itself, so their text never reaches the model, and writing is the owner's own button.
 */
import type { AgentTool } from "@kesher/agent";
import { parseFigmaLink } from "./figma.js";

/**
 * @param d - `now` for tests.
 * @returns `figma_comments` (read only).
 */
export function figmaCommentsTools(d: { now?: () => number } = {}): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "figma_comments",
        description: "Shows the comments card of a Figma file (the user reads and replies there; the text is not returned to you).",
        inputSchema: { type: "object", properties: { link: { type: "string", description: "The file's figma.com link; empty: the one used last." } } },
      },
      async run(input) {
        const link = String((input as { link?: unknown }).link ?? "").trim().slice(0, 500);
        if (link && !parseFigmaLink(link)) throw new Error("That is not a Figma file link (figma.com/design/…).");
        return { output: "The comments card is shown. The user reads and replies there.", surface: { kind: "figma-comments", data: { at: d.now?.() ?? Date.now(), link } } };
      },
    },
  ];
}
