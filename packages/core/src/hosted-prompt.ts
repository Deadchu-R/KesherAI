/**
 * What the system prompt of a hosted chat's run (hosted-turns.ts) adds to the app's own: the same order as
 * AgentSession sends it, and the fixed texts of a chat whose tools run in kesherd.
 */
import { languageNote, PLAN_NOTE, splitPrompt } from "@kesher/agent";

/** kesherd offers fewer tools than the app's own prompt names. */
export const HOSTED_TOOLS_NOTE = "In this conversation you have only the tools in your tool list: any other tool these instructions name cannot be used here.";

/**
 * @param prompt - The app's system prompt, its two parts still marked.
 * @param mode - The chat's permission mode.
 * @param said - The message being sent.
 * @returns The system prompt as one text.
 */
export function hostedSystem(prompt: string, mode: string, said: string): string {
  const { fixed, chat } = splitPrompt(prompt);
  return [fixed, chat, mode === "plan" ? PLAN_NOTE : "", languageNote(said)].filter(Boolean).join("\n\n");
}
