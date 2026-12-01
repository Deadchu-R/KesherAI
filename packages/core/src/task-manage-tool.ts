import type { AgentTool } from "@kesher/agent";
import { parseTaskChatAsk, type TaskChatAnswer, type TaskChatAsk } from "@kesher/shared";
import { randomBytes } from "node:crypto";

/** What the tool needs: the task chat's desk (the same one the hub page and the Tasks page talk to). */
export type TaskChatCall = (ask: TaskChatAsk) => Promise<TaskChatAnswer>;

/** The answer as plain text for the model: the words, the proposed changes (with the id to apply), the log rows. */
function answerText(a: TaskChatAnswer): string {
  const lines = [a.text];
  for (const x of a.proposal?.actions ?? []) lines.push(`- ${x.op}: ${"title" in x ? x.title : ""}`);
  if (a.proposal) lines.push(`proposalId: ${a.proposal.id}${a.proposal.destructive ? " (closes several tasks: apply needs confirm_bulk=true, only when the user said yes to closing them)" : ""}`);
  for (const r of a.log ?? []) lines.push(`log ${r.id}: ${r.text}${r.undone ? " (undone)" : r.undoable ? "" : " (cannot be undone)"}`);
  return lines.join("\n");
}

/**
 * `manage_tasks`: manage the task list by talking, from any chat (Roee, 2.12). The same task chat as the hub page and
 * the Tasks page: `say` takes a sentence ("add a task to fix X", "move the watch tasks to the top", "give X to Gemini
 * code", "close duplicates", "what is stuck", "what waits for me") and answers or proposes changes; nothing changes
 * until `apply` names the proposal, and the person must have said yes to it. Every applied change is in the action
 * log for 24 hours (`log`) and `undo` reverses it. The tool's risk is `write`, so the chat's permission mode asks first.
 */
export function manageTasksTool(call: TaskChatCall): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "manage_tasks",
      description:
        "Manage Roee's task list by sentence. op 'say' + text: add a task, split one, move tasks to the top, change a category, give a task to Gemini/Antigravity/local/etc, close duplicates or finished work, or ask what runs, what is stuck, what waits for him, the quotas. It answers or PROPOSES changes (nothing changes yet). op 'apply' + proposal_id: only after the user said yes (confirm_bulk=true only if it closes several tasks and the user agreed to that). op 'log': changes of the last 24 hours. op 'undo' (+ log_id, else the newest): reverse a change.",
      inputSchema: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["say", "apply", "log", "undo"] },
          text: { type: "string", description: "For say: the sentence, in the user's words." },
          proposal_id: { type: "string" },
          confirm_bulk: { type: "boolean" },
          log_id: { type: "string" },
        },
        required: ["op"],
      },
    },
    async run(input) {
      const op = String(input.op ?? "say");
      const raw = {
        chatId: randomBytes(9).toString("base64url"),
        op: op === "apply" ? "apply" : op,
        at: Date.now(),
        ...(typeof input.text === "string" ? { text: input.text } : {}),
        ...(typeof input.proposal_id === "string" ? { proposalId: input.proposal_id } : {}),
        ...(input.confirm_bulk === true ? { confirmBulk: true } : {}),
        ...(typeof input.log_id === "string" ? { logId: input.log_id } : {}),
      };
      const ask = parseTaskChatAsk(raw);
      if (!ask || !["say", "apply", "log", "undo"].includes(op)) return { output: "Not understood: op must be say, apply, log or undo (say needs text, apply needs proposal_id)." };
      try {
        return { output: answerText(await call(ask)) };
      } catch (e) {
        return { output: `Task chat is not available: ${(e as Error).message}` };
      }
    },
  };
}
