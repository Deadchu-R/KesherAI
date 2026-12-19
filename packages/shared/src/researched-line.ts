/**
 * The closing line every prompt sent to Gemini asks for (Roee, 19.12): the last line of Gemini's message names which
 * researches it did, so the reader marks exactly those done and warns when the line is missing. One wording, shared by
 * every prompt builder ({@link researchedRule}) and by the reader ({@link parseResearchedLine}).
 */

/** The label of the line that lists the researches that were done (Hebrew; English "Researched:" is read too). */
export const RESEARCHED_LABEL = "נחקרו:";

/** The label of the line that lists the researches that were not done. */
export const NOT_RESEARCHED_LABEL = "לא נחקרו:";

/**
 * The rule text to append to a prompt: end the message with the closing line.
 *
 * @param ids - The research numbers the prompt asks for (as `KesherAI#N`), in order.
 * @returns One paragraph, the same wording everywhere.
 */
export function researchedRule(ids: readonly number[]): string {
  const tags = ids.map((id) => `#${id}`).join(", ");
  const some = ids[0] === undefined ? "#<n>" : `#${ids[0]}`;
  return `Closing line (mandatory): end your whole message with one last line alone, in this exact format: "${RESEARCHED_LABEL} ${tags || "#<n>"}" (the numbers as written in this prompt, KesherAI#N, for the researches you did). If you did not research one of them, write a second line "${NOT_RESEARCHED_LABEL} ${some}" with its number.`;
}

/** What {@link parseResearchedLine} found. */
export interface ResearchedLine {
  /** The numbers listed as researched. */
  done: number[];
  /** The numbers listed as not researched. */
  not: number[];
}

const MARKS = new RegExp(["[", "\\u200b-\\u200f", "\\u202a-\\u202e", "\\u2066-\\u2069", "\\ufeff", "]"].join(""), "g");
const LINE = /^[\s>*_#-]*(לא\s+נחקרו|נחקרו|not\s+researched|researched)\s*[:：]\s*(.*)$/i;

/**
 * Finds the closing line(s) in a message, in Hebrew or English ("נחקרו: #65, #66", "Researched: #65, #66",
 * "לא נחקרו: #70", "Not researched: #70"). Markdown marks and RTL marks around the line are ignored; the last line of each
 * kind wins.
 *
 * @param text - Gemini's message.
 * @returns The numbers, or undefined when no such line is there.
 */
export function parseResearchedLine(text: string): ResearchedLine | undefined {
  let done: number[] | undefined;
  let not: number[] | undefined;
  for (const raw of text.split("\n")) {
    const m = LINE.exec(raw.replace(MARKS, "").replace(/[*_]+$/g, "").trim());
    if (!m) continue;
    const nums = [...m[2]!.matchAll(/(?:kesherai)?#(\d{1,6})/gi)].map((x) => Number(x[1]));
    if (/^(לא|not)/i.test(m[1]!)) not = nums;
    else done = nums;
  }
  return done || not ? { done: done ?? [], not: not ?? [] } : undefined;
}
