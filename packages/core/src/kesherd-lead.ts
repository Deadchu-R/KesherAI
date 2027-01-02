/**
 * The start of a lead that kesherd asks for while it runs the lead session (kesherd-work.ts, `lead-session`). The run is
 * the app's (server/build-lead-session.ts, with the owner's switch); the prompt is kesherd's text, so the app checks it
 * and when it is asked.
 */
import { findLeaks } from "@kesher/shared";
import type { WorkSwitch } from "./kesherd-work.js";
import type { LeadSession } from "./lead-session.js";

/** Longer than the prompts of a resumed lead. */
const MAX_PROMPT = 8000;

/**
 * @param lead - The app's lead session (undefined in a worker).
 * @param work - The switch.
 * @param prompt - What the new lead is told.
 * @throws When the lead session is not kesherd's, the prompt may not go to a model, or a lead showed life lately (which
 * also holds a second start back while one is at work).
 */
export async function wakeLeadForKesherd(lead: Pick<LeadSession, "hold" | "restart"> | undefined, work: Pick<WorkSwitch, "handed">, prompt: string): Promise<void> {
  if (!lead || !work.handed("lead-session")) throw new Error("No lead session here for the engine.");
  if (!prompt.trim() || prompt.length > MAX_PROMPT || prompt.startsWith("-")) throw new Error("Not a lead's prompt.");
  if (findLeaks(prompt).length) throw new Error("The prompt looks like it holds a key or a token.");
  if (lead.hold() !== "none") throw new Error("The lead is at work.");
  await lead.restart(prompt);
}
