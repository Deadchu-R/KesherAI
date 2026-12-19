import type { AgentTool } from "@kesher/agent";
import type { ResumeContext, ResumeItem, ResumeReason } from "./resume-board.js";

/** The "Continue what was running" card's operations (resume-board.ts), as the chat uses them. */
export interface ResumeChatOps {
  list(): Promise<{ reason?: ResumeReason; at?: string; items: ResumeItem[] }>;
  act(id: string, action: "continue" | "drop", ctx: ResumeContext): Promise<boolean>;
}

/** Item ids are `<source>:<its own id>`. */
const ID = /^[\w.:@/-]{1,200}$/;

/** One item as a short line: id, kind, title, where it stood, and whether it goes on by itself. */
function line(i: ResumeItem): string {
  const auto = i.auto ? " (continues by itself; Drop only / ממשיך לבד, רק הפסקה)" : "";
  return `- ${i.id} [${i.kind}] ${i.title}${i.detail ? ` — ${i.detail}` : ""}${auto}`;
}

/**
 * The chat path to "Continue what was running" (work list 3-RS): list the card's items, then Continue or Drop one.
 * The chat counts as a remote request (`local: false`), so a task inbox item still asks for the usual approval, the
 * same as the phone's Continue; an item that goes on by itself can only be dropped.
 *
 * @param ops - The resume board's list and act.
 * @returns The chat tool `resume_work`.
 */
export function resumeChatTools(ops: ResumeChatOps): AgentTool[] {
  return [
    {
      risk: "write",
      askFirst: (input) => {
        if (input.action === "continue") return `Continue ${String(input.id)} where it stopped. להמשיך את ${String(input.id)} מאיפה שנעצר.`;
        if (input.action === "drop") return `Drop ${String(input.id)} from "Continue what was running". להוריד את ${String(input.id)} מ"המשך את מה שרץ".`;
        return undefined;
      },
      spec: {
        name: "resume_work",
        description:
          'The "Continue what was running" card: work a restart, an update or a stuck-stop cut off. list shows each item (its id, kind, title); continue starts one again, drop removes it. Items marked "continues by itself" can only be dropped. המשך את מה שרץ: רשימה, המשך או הסרה של פריט.',
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["list", "continue", "drop"] },
            id: { type: "string", maxLength: 200, description: "The item's id from list (continue and drop). מזהה הפריט מהרשימה." },
          },
          required: ["action"],
          additionalProperties: false,
        },
      },
      async run({ action, id }) {
        if (action === "list") {
          const { reason, items } = await ops.list();
          if (!items.length) return { output: "Nothing waits on the card. אין מה להמשיך." };
          const why = reason ? ` (after the ${reason})` : "";
          return { output: [`${items.length} waiting${why}. ממתינים: ${items.length}.`, ...items.map(line)].join("\n") };
        }
        if (action !== "continue" && action !== "drop") throw new Error("Use list, continue or drop. בחרו list, continue או drop.");
        if (typeof id !== "string" || !ID.test(id)) throw new Error("Give the item's id from list. הזינו את מזהה הפריט מהרשימה.");
        if (action === "continue") {
          const item = (await ops.list()).items.find((i) => i.id === id);
          if (item?.auto) throw new Error("It continues by itself; it can only be dropped. הוא ממשיך לבד; אפשר רק להסיר.");
        }
        const ok = await ops.act(id, action, { local: false });
        if (!ok) return { output: `${id} is no longer waiting. הפריט כבר לא ממתין.` };
        return { output: action === "continue" ? `Continuing ${id}. ממשיך.` : `Dropped ${id}. הוסר.` };
      },
    },
  ];
}
