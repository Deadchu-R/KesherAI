/**
 * The chat's `gemini_code_status` tool (Tasks > Gemini code in the chat): a read-only look at the small code tasks the
 * Gemini chat agents hold, took or were refused, and the agent letters. Its result opens the "gemini-code" surface
 * (apps/web/src/pages/GeminiCodeTab.tsx, the same page as the Tasks tab); every action (add, release, offer again) is the
 * page's own API call, never a model turn. The model reads counts and short titles only.
 */
import type { AgentTool } from "@kesher/agent";
import { chatCodeText, type ChatCodeView } from "@kesher/shared";

/** What the tool reads. */
export interface GeminiCodeToolDeps {
  /** The lane's view (the task inbox's `chatCodeView`). */
  view: () => Promise<ChatCodeView>;
}

/**
 * The tool.
 *
 * @param d - Where the view comes from.
 * @returns `gemini_code_status` (read only).
 */
export function geminiCodeTools(d: GeminiCodeToolDeps): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "gemini_code_status",
        description: "Shows the small code tasks KesherAI hands to Gemini chat agents (kesher_next_code / kesher_submit_code): which wait for a chat, which are reserved for an agent letter until a time, diffs received, checks running, branches pushed for review, refused diffs with the reason, and which agent letters (E to H) were last seen. Read only; the page has the buttons to add a task, release a reservation or offer a refused one again.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const v = await d.view();
        return { output: chatCodeText(v), surface: { kind: "gemini-code", data: v } };
      },
    },
  ];
}
