/**
 * What may be sent to a third-party coding agent (GhostCLI's relay, the free Gemini key) and in which order its models
 * are tried. The app's own runner and the kesherd task engine's host calls (kesherd-agent-run.ts) use the same checks.
 */
import { GEMINI_CODE_DEFAULTS, GEMINI_CODE_SIZES, freeProviderOf, matchRelayModel, relayCheapFirst, relayProviderOf, safeForRelay, safeForTrainingProvider, type GeminiCodeSettings, type InboxTaskSpec } from "@kesher/shared";
import { scanDiff } from "./inbox-policy.js";

/** The task fields the checks read, with its size. */
export type SentTask = Parameters<typeof safeForRelay>[0] & Parameters<typeof safeForTrainingProvider>[0] & Pick<InboxTaskSpec, "title">;

/** Whether the privacy scan finds nothing in the text that would be sent. */
export const promptClean = (prompt: string, me: { username?: string; home?: string } = {}): boolean => scanDiff(prompt.split("\n").map((l) => `+${l}`).join("\n"), me).length === 0;

/**
 * @param agent - Where the task would go.
 * @param t - The task, with its size.
 * @param prompt - Exactly the text that would be sent.
 * @param freeTrainingOk - The executor's setting (unset counts as on, as the settings' defaults fill it).
 * @param me - This computer's user name and home folder.
 * @returns `trainOk`: a service that may train may get it; `relayOk`: GhostCLI may get it.
 */
export function sendChecks(agent: "opencode" | "ghostcli" | "gemini-code", t: SentTask, prompt: string, freeTrainingOk: boolean | undefined, me: { username?: string; home?: string } = {}) {
  const clean = promptClean(prompt, me);
  // Services that may train on prompts get a task only when the setting allows it, the task is low-risk and not about
  // security (safeForTrainingProvider), and the privacy scan finds nothing. Gemini code: M tasks too (never L).
  const safeTrain = agent === "gemini-code" ? safeForTrainingProvider(t, GEMINI_CODE_SIZES) : safeForTrainingProvider(t);
  const trainOk = agent !== "ghostcli" && freeTrainingOk !== false && safeTrain.ok && clean;
  const relayOk = agent === "ghostcli" && safeForRelay(t).ok && clean;
  return { clean, safeTrain, trainOk, relayOk };
}

/** The model Gemini code runs: the setting when it is a free Gemini Flash id, else the default (never a paid model). */
export function geminiModelOf(settings: GeminiCodeSettings | undefined): string {
  const m = (settings ?? GEMINI_CODE_DEFAULTS).model;
  return freeProviderOf(m)?.id === "gemini" ? m : GEMINI_CODE_DEFAULTS.model;
}

/**
 * GhostCLI's models for a task, in order. A task with its own model gets only that one (a bare name is matched against
 * what the relay lists; none when it lists no such model). Else the settings' order (those the relay lists), then the
 * rest of what it lists, strongest first. With no order set, Sonnet leads (the cheap default).
 *
 * @param models - The settings' order.
 * @param listed - What the relay lists.
 * @param first - The task's model, when it is one of GhostCLI's.
 */
export function ghostcliModelOrder(models: readonly string[], listed: string[], first?: string): string[] {
  const wanted = models.filter((m) => relayProviderOf(m) && (!listed.length || listed.includes(m)));
  if (first) {
    const own = relayProviderOf(first) ? first : matchRelayModel(first, listed);
    return own ? [own] : [];
  }
  return [...new Set([...wanted, ...(models.length ? listed : relayCheapFirst(listed))])];
}
