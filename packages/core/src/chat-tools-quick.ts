import type { AgentTool } from "@kesher/agent";
import { ASK_TOOL, findLeaks, QUICK_LARGE_TOOL, quickLargeQuery } from "@kesher/shared";
import { parseAsk, type AskCode, type AskInput, type AskResult } from "./quick-ask.js";

type QuickLargeAction = "status" | "on" | "off";

/** The operations the chat shares with the quick-answer API and the task inbox. */
interface QuickChatOps {
  ask(input: AskInput): Promise<AskResult>;
  setModel(id: string, model: string): Promise<{ model?: string }>;
  large(action: QuickLargeAction, end?: { until?: string; hours?: number }): Promise<{ ok: boolean; text: string }>;
}

function chatLargeQuery(input: Record<string, unknown>): ReturnType<typeof quickLargeQuery> {
  if (input.action === "on" && input.until !== undefined && typeof input.until !== "string") {
    return { fault: 'until must be a clock time, "HH:MM".' };
  }
  return quickLargeQuery(input.action === "show" ? { action: "status" } : input);
}

/**
 * Offers quick provider answers, a per-task model override and the daytime large-model switch in chat.
 *
 * @param ops - The existing quick-answer, task inbox and connector operations.
 * @param code - For a chat's tools: its code folder now (undefined for a chat that is not a code chat).
 * @returns The chat tools.
 */
export function quickChatTools(ops: QuickChatOps, code?: () => AskCode | undefined): AgentTool[] {
  return [
    {
      risk: "write",
      askFirst: (input) => `Change task ${String(input.taskId)} model to ${String(input.model || "its executor default")}. שינוי המודל למשימה.`,
      spec: {
        name: "set_task_model",
        description: "Set the model for one task in the task inbox. For Codex use <model>@<low|medium|high> (e.g. gpt-6.3-astra@high). Use an empty model to restore the executor default. שינוי מודל למשימה אחת בתיבת המשימות.",
        inputSchema: {
          type: "object",
          properties: {
            taskId: { type: "string", pattern: "^[\\w-]{1,64}$" },
            model: { type: "string", maxLength: 80 },
          },
          required: ["taskId", "model"],
          additionalProperties: false,
        },
      },
      async run({ taskId, model }) {
        if (typeof taskId !== "string" || !/^[\w-]{1,64}$/.test(taskId) || typeof model !== "string" || model.length > 80) {
          throw new Error("Give a task ID and model. הזינו מזהה משימה ומודל.");
        }
        const task = await ops.setModel(taskId, model.trim());
        return { output: task.model ? `Task ${taskId} will use ${task.model}. המודל למשימה: ${task.model}.` : `Task ${taskId} will use its executor default. המשימה תשתמש בברירת המחדל של הסוכן.` };
      },
    },
    {
      risk: "read",
      // The question leaves the computer: one that holds a key or personal data is shown to the user first.
      askFirst: (input) => (findLeaks(`${String(input.system ?? "")}\n${String(input.prompt ?? "")}`).length
        ? `Send a question that seems to hold a key or personal data to ${String(input.prefer)}. שליחת שאלה שנראה שיש בה מפתח או פרט אישי לספק ${String(input.prefer)}.`
        : undefined),
      spec: {
        name: "quick_ask",
        description: "Ask one named provider (e.g. codex, claude, ghostcli, gemini) for a quick answer when the user asks. Uses /v1/ask and the provider's quota. Send only the question intended for that provider. שאלה מהירה לספק לפי שמו.",
        inputSchema: {
          ...ASK_TOOL.inputSchema,
          properties: {
            ...ASK_TOOL.inputSchema.properties,
            prefer: { ...ASK_TOOL.inputSchema.properties.prefer, description: "The provider by name. שם הספק." },
            model: { type: "string", maxLength: 500, description: "Optional model from that provider. מודל של הספק, אם נבחר." },
          },
          required: ["prompt", "prefer"],
        },
      },
      async run(input) {
        if (typeof input.prefer !== "string" || ["auto", "local", "cloud"].includes(input.prefer)) {
          throw new Error("Name one provider in prefer. ציינו שם ספק בשדה prefer.");
        }
        const ask = parseAsk(input);
        if ("error" in ask) throw new Error(ask.error);
        const from = code?.();
        return { output: JSON.stringify(await ops.ask(from ? { ...ask, code: from } : ask)) };
      },
    },
    {
      risk: "read",
      askFirst: (input) => {
        const q = chatLargeQuery(input);
        if ("fault" in q || q.largeAction === "status") return undefined;
        if (q.largeAction === "off") return "Turn off daytime access for large local models. כיבוי מודלים מקומיים גדולים בשעות היום.";
        const end = q.largeUntil ?? `${q.largeHours} hours / שעות`;
        return `Allow large local models in the daytime until ${end}. אישור להרצת מודלים מקומיים גדולים בשעות היום עד ${end}.`;
      },
      spec: {
        name: "quick_large",
        description: QUICK_LARGE_TOOL.description + " הצגה, הפעלה עד שעת סיום או כיבוי של מודל מקומי גדול ביום.",
        inputSchema: {
          ...QUICK_LARGE_TOOL.inputSchema,
          properties: {
            ...QUICK_LARGE_TOOL.inputSchema.properties,
            action: { type: "string", enum: ["show", "status", "on", "off"], description: "Show status, turn on until a specified end, or turn off. הצגה, הפעלה עד זמן סיום או כיבוי." },
          },
        },
      },
      async run(input) {
        const q = chatLargeQuery(input);
        if ("fault" in q) throw new Error(`בדקו את הפעולה ואת זמן הסיום. ${q.fault}`);
        const result = await ops.large(q.largeAction, {
          ...(q.largeUntil !== undefined ? { until: q.largeUntil } : {}),
          ...(q.largeHours !== undefined ? { hours: q.largeHours } : {}),
        });
        if (!result.ok) throw new Error(result.text);
        return { output: result.text };
      },
    },
  ];
}
