/**
 * The chat's `running_work` tool (3-RS): the "Continue what was running" card from the chat. Lists what the last close
 * cut off, and continues or drops one item on the owner's yes, through the same board as the card (resume-board.ts).
 * From the chat nobody can know the answer came from this computer, so continuing follows the phone's rules (an
 * Antigravity task sends its usual Run approval).
 */
import type { AgentTool } from "@kesher/agent";
import type { ResumeBoard, ResumeItem } from "./resume-board.js";

/** What the tool needs from the card's board (absent in a worker, which has no card). */
export type ResumeChatOps = Pick<ResumeBoard, "list" | "act">;

/**
 * The answer text of the list: one line per item, with its id for continue or drop.
 *
 * @param items - What waits on the card.
 */
export function runningWorkText(items: readonly ResumeItem[]): string {
  if (!items.length) return "Nothing was cut off. אין עבודה שנקטעה.";
  const lines = items.map((i) => `- ${i.id}: ${i.title} (${i.kind}${i.detail ? `, ${i.detail}` : ""}; stopped ${i.at})${i.auto ? " continues by itself, drop only / ממשיך לבד" : ""}`);
  return `${items.length} waiting / ממתינים:\n${lines.join("\n")}`;
}

/**
 * Offers the "Continue what was running" card in chat.
 *
 * @param board - The card's board, read when the tool runs.
 * @returns The chat tools.
 */
export function resumeChatTools(board: () => ResumeChatOps | undefined): AgentTool[] {
  return [
    {
      risk: "write",
      // The list is read-only; continuing or dropping asks first.
      askFirst: (input) =>
        input.action === "continue" ? `Continue the cut-off work ${String(input.id ?? "")}. המשך העבודה שנקטעה.` : input.action === "drop" ? `Drop the cut-off work ${String(input.id ?? "")}. ויתור על העבודה שנקטעה.` : undefined,
      spec: {
        name: "running_work",
        description: "The \"Continue what was running\" card: work the last close, restart or update cut off (chats, media jobs, helpers, task inbox, self-work, downloads, engine syncs). action \"list\" (default) shows the items with their ids; \"continue\" or \"drop\" with \"id\" acts on one item. מה היה באמצע לפני הסגירה: הצגה, המשך או ויתור.",
        inputSchema: { type: "object", properties: { action: { type: "string", enum: ["list", "continue", "drop"] }, id: { type: "string", maxLength: 300, description: "The item's id from the list." } }, additionalProperties: false },
      },
      async run(input) {
        const action = input.action ?? "list";
        if (action !== "list" && action !== "continue" && action !== "drop") throw new Error('action must be "list", "continue" or "drop". הפעולה חייבת להיות list, continue או drop.');
        const card = board();
        if (!card) throw new Error("There is no card here. אין כאן כרטיס המשך.");
        const { items } = await card.list();
        if (action === "list") return { output: runningWorkText(items) };
        const item = items.find((i) => i.id === input.id);
        if (!item) throw new Error("No such item; list first. אין פריט כזה, הציגו קודם את הרשימה.");
        if (action === "continue" && item.auto) throw new Error("It continues by itself; it can only be dropped. הפריט ממשיך לבד, אפשר רק לוותר עליו.");
        if (!(await card.act(item.id, action, { local: false }))) throw new Error("It is no longer waiting. הפריט כבר לא ממתין.");
        return { output: action === "continue" ? `Continued: ${item.title}. ממשיך.` : `Dropped: ${item.title}. ירד מהרשימה.` };
      },
    },
  ];
}
