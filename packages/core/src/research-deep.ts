/**
 * "Deep Research" prompts (Tasks › Research › "מחקר מעמיק"): a research that is long or has several parts goes to
 * Gemini's Deep Research instead of a regular chat or a queue agent. Deep Research cannot use the KesherAI connector,
 * so its prompt is standalone: the topic, the context, the output rule, a final title the reader recognises
 * (`KesherAI#<id>`), and the common delivery ending ({@link submitEnding}): submit when the tool is there, else leave
 * the full report in the chat (then it is pasted into the connected agent chat with step 2).
 *
 * Pure functions only.
 */

import { DEEP_STEP2_RULE } from "@kesher/shared";

/** Prompt ids marked deep once, on load, because they were made before the flag existed (Roee, 02.12). */
export const DEEP_BACKFILL_IDS: readonly number[] = [39, 42, 43];

/**
 * Whether a topic should be a Deep Research: only when asked for outright ("deep" / "מעמיק") or when the caller passes
 * an explicit flag. Length and part-count guesses are no longer used, so ordinary long prompts stay in the regular tab.
 *
 * @param topic - The research topic.
 * @param explicit - The caller's own choice (`deep` in the request); it wins over the keyword check.
 */
export function isDeepTopic(topic: string, explicit?: unknown): boolean {
  if (typeof explicit === "boolean") return explicit;
  const t = topicPart(topic);
  return /\bdeep\b|מעמיק/i.test(t);
}

/**
 * The topic part of a prompt's text: without the leading size prefix ("L:", "M:", "S:") and without the
 * "(done when: …)" tail that task titles carry, so only the subject itself is measured.
 *
 * @param topic - The raw topic (a task title or the owner's own text).
 */
export function topicPart(topic: string): string {
  return topic
    .trim()
    .replace(/^[SML]\s*:\s*/i, "")
    .replace(/\s*\(?\s*done when\s*:[\s\S]*$/i, "")
    .trim();
}

/** The KesherAI connector's tool that takes a finished research report (docs/GEMINI_MCP.md). */
export const SUBMIT_TOOL = "kesher_submit_research";

/** How Gemini writes sources before sending a report through the connector. */
export const RESEARCH_SOURCE_RULE = "Put each source on a separate plain-text bullet in report_markdown. Example: \"- Page title — Site name — developers[.]google[.]com / ml-kit / genai / prompt / android / get-started\". Preserve the path, query and fragment, spacing the slashes as shown. Use no live URLs or Markdown links anywhere in the submission. Send sources as [].";

/**
 * The ending of every research prompt (single, Deep Research, batch; Roee, 03.12): submit the FULL report through the
 * KesherAI connector with its exact `KesherAI#<n>` title, keep the full report in the chat if submission fails
 * (the reader takes it from there; the reader skips a prompt the connector already
 * delivered, so a report is never saved twice), and one closing line that says which ids went in and which did not.
 *
 * @param ids - The prompt ids the prompt asks for, in order (one for a single research, several for a batch).
 * @returns The text to append at the very end of the prompt.
 */
export function submitEnding(ids: readonly number[]): string {
  const tags = ids.map((id) => `#${id}`).join(" ");
  const one = ids.length === 1;
  return [
    "Delivery (do this last):",
    `- Submit the FULL report${one ? "" : " of each research"} (the whole text, not a summary) with the KesherAI connector's ${SUBMIT_TOOL} tool once per report. Its title must start with "KesherAI#<n>" exactly as written in this prompt${one ? ` (KesherAI#${ids[0]})` : ""}.`,
    `- ${RESEARCH_SOURCE_RULE}`,
    `- If submission is refused, returns an error, or the tool is unavailable, paste the FULL report${one ? "" : "s that did not go through"} here in the chat. Do not retry.`,
    `- End your answer with one last line alone: "נחקרו: ${tags}" for the ids submitted, or "לא הוגשו: #<n> <reason>" for any id that was not submitted (both lines when some were and some were not).`,
  ].join("\n");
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
  return `${p.title}\n\nResearch topic: ${p.topic}\n\nContext: ${p.context}\n\nOutput rule: ${p.rule}\n\nTitle the final report KesherAI#${p.id}.\n\n${submitEnding([p.id])}`;
}

/**
 * Step 2: the short prompt for the connected KesherAI agent chat, to paste with the finished Deep Research report.
 *
 * @param id - The prompt's number.
 */
export function buildDeepSubmitPrompt(id: number): string {
  return `Here is the Deep Research report for KesherAI#${id}. Keep the full report, converting any live citations to the plain-text source format below. Use the title KesherAI#${id}.\n\n${DEEP_STEP2_RULE}\n\n${submitEnding([id])}\n\n[paste the report here]`;
}
