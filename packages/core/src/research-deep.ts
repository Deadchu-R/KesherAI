/**
 * "Deep Research" prompts (Tasks › Research › "מחקר מעמיק"): a research that is long or has several parts goes to
 * Gemini's Deep Research instead of a regular chat or a queue agent. Deep Research cannot use the KesherAI connector,
 * so its prompt is standalone: the topic, the context, the output rule, a final title the reader recognises
 * (`KesherAI#<id>`), and a note to paste the finished report into the connected agent chat.
 *
 * Pure functions only.
 */

/** A topic longer than this many characters counts as deep. */
export const DEEP_MIN_LENGTH = 140;

/** Prompt ids marked deep once, on load, because they were made before the flag existed (Roee, 02.12). */
export const DEEP_BACKFILL_IDS: readonly number[] = [39, 42, 43];

/**
 * Whether a topic should be a Deep Research: asked for outright ("deep" / "מעמיק"), long, or in several parts.
 *
 * @param topic - The research topic.
 * @param explicit - The caller's own choice (`deep` in the request); it wins over the guess.
 */
export function isDeepTopic(topic: string, explicit?: unknown): boolean {
  if (typeof explicit === "boolean") return explicit;
  const t = topic.trim();
  if (/\bdeep\b|מעמיק/i.test(t)) return true;
  if (t.length >= DEEP_MIN_LENGTH) return true;
  // Several parts: three or more separators of a list ("; ", " + ", numbered items) or "and" chains.
  const parts = t.split(/;|\s\+\s|\s\/\s|\(\d+\)|\b\d+[.)]\s/).filter((x) => x.trim()).length;
  return parts >= 3;
}

/**
 * Step 1: the standalone prompt for Gemini's Deep Research (a new chat with Deep Research on and the connector off; Google
 * blocks the two together, so it holds no connector or submit instructions, only the title the report must carry).
 *
 * @param p.id - The prompt's number.
 * @param p.title - The prompt's title (`KesherAI#<id> <topic>`).
 * @param p.topic - What to research.
 * @param p.context - What KesherAI is (one paragraph).
 * @param p.rule - The output rule.
 */
export function buildDeepPrompt(p: { id: number; title: string; topic: string; context: string; rule: string }): string {
  return `${p.title}\n\nResearch topic: ${p.topic}\n\nContext: ${p.context}\n\nOutput rule: ${p.rule}\n\nTitle the final report KesherAI#${p.id}.`;
}

/**
 * Step 2: the short prompt for the connected KesherAI agent chat, to paste with the finished Deep Research report.
 *
 * @param id - The prompt's number.
 */
export function buildDeepSubmitPrompt(id: number): string {
  return `Here is the Deep Research report for KesherAI#${id}. Submit it as-is with the title KesherAI#${id}.\n\n[paste the report here]`;
}
