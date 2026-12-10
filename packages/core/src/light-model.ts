import type { DistillAsk } from "@kesher/agent";

/**
 * Light jobs for a small non-reasoning local model (task r-20261203-36): a chat's title, its tags and the rewriting of
 * a search question. They reuse the distill layer's model call ({@link distillAsk} in distill-model.ts: the GGUF chosen
 * in Settings → Chats → Model team, loaded only for the call, or the model loaded beside the main one), so nothing is
 * installed or kept in memory for them. Nothing runs without that model: every job answers undefined and the caller
 * keeps what it had (the first line of the message as the title, the question as it was).
 *
 * Limits: the input is cut to {@link INPUT_CHARS}, the answer is cleaned and cut ({@link cleanTitle} and the others)
 * and a hard ceiling ({@link LightCeiling}) keeps a busy hour from turning into endless small calls.
 */

/** The jobs. */
export type LightKind = "title" | "tags" | "query";

/** The most characters of the input the small model reads. */
export const INPUT_CHARS = 1500;
/** Default calls per hour, all jobs together. */
export const LIGHT_PER_HOUR = 30;

/** Instructions per job: one short answer, no explanation, in the language of the text. */
const SYSTEM: Record<LightKind, string> = {
  title: "Write a title of at most 6 words for the user's message, in the same language as the message. Answer with the title only: no quotes, no full stop, no explanation.",
  tags: "Give 3 to 5 short topic tags for the user's text, in the same language as the text, separated by commas. Answer with the tags only.",
  query: "Rewrite the user's message as one short web or document search query (at most 12 words), keeping names, numbers and the language of the message. Answer with the query only.",
};

/** A sliding one-hour ceiling on small-model calls. */
export class LightCeiling {
  private readonly stamps: number[] = [];

  /**
   * @param perHour - The most calls in any hour.
   * @param now - The clock (tests pass their own).
   */
  constructor(private readonly perHour = LIGHT_PER_HOUR, private readonly now: () => number = Date.now) {}

  /**
   * Counts a call when the ceiling allows it.
   *
   * @returns Whether the call may go ahead.
   */
  take(): boolean {
    const t = this.now();
    while (this.stamps.length && t - this.stamps[0]! >= 3_600_000) this.stamps.shift();
    if (this.stamps.length >= this.perHour) return false;
    this.stamps.push(t);
    return true;
  }
}

/** Removes quotes, markdown marks and a leading label ("Title:") from a model answer's first line. */
function firstLine(text: string): string {
  const line = text.trim().split(/\r?\n/).find((l) => l.trim()) ?? "";
  return line.replace(/^(title|query|tags)\s*[:：]\s*/i, "").replace(/^[\s"'“”‘’`*#>-]+|[\s"'“”‘’`*]+$/g, "").replace(/\s+/g, " ");
}

/**
 * A chat title from the model's answer.
 *
 * @param text - The answer.
 * @returns At most 60 characters, or undefined when nothing usable came back.
 */
export function cleanTitle(text: string): string | undefined {
  const t = firstLine(text).replace(/[.。]$/, "");
  if (t.length < 2) return undefined;
  return t.length > 60 ? `${t.slice(0, 57)}…` : t;
}

/**
 * Tags from the model's answer.
 *
 * @param text - The answer.
 * @returns Up to 5 distinct tags of at most 24 characters each, in the order given (empty when nothing usable).
 */
export function cleanTags(text: string): string[] {
  const out: string[] = [];
  for (const raw of firstLine(text).split(/[,،;\n]/)) {
    const tag = raw.replace(/^[#\s]+|\s+$/g, "").toLowerCase();
    if (tag.length >= 2 && tag.length <= 24 && !out.includes(tag)) out.push(tag);
    if (out.length === 5) break;
  }
  return out;
}

/**
 * A search query from the model's answer.
 *
 * @param text - The answer.
 * @returns At most 160 characters, or undefined when nothing usable came back.
 */
export function cleanQuery(text: string): string | undefined {
  const t = firstLine(text);
  return t.length < 2 ? undefined : t.slice(0, 160);
}

/**
 * One light job.
 *
 * @param o.ask - The small model's call (distill-model.ts); a model that is not there answers undefined.
 * @param o.ceiling - The hourly ceiling; a call over it is not made.
 * @param o.kind - Which job.
 * @param o.text - What to work on (cut to {@link INPUT_CHARS}).
 * @param o.signal - Stops it.
 * @returns The cleaned answer (a string, or the tags as an array), or undefined: no model, over the ceiling, an error
 *   or an unusable answer. The caller then keeps what it has.
 */
export async function lightJob(o: { ask: DistillAsk; ceiling: LightCeiling; kind: "title" | "query"; text: string; signal: AbortSignal }): Promise<string | undefined>;
export async function lightJob(o: { ask: DistillAsk; ceiling: LightCeiling; kind: "tags"; text: string; signal: AbortSignal }): Promise<string[] | undefined>;
/** Implementation of the overloads above. */
export async function lightJob(o: { ask: DistillAsk; ceiling: LightCeiling; kind: LightKind; text: string; signal: AbortSignal }): Promise<string | string[] | undefined> {
  const text = o.text.trim().slice(0, INPUT_CHARS);
  if (!text || !o.ceiling.take()) return undefined;
  const answer = await o.ask({ system: SYSTEM[o.kind], user: text, signal: o.signal }).catch(() => undefined);
  if (!answer) return undefined;
  if (o.kind === "title") return cleanTitle(answer);
  if (o.kind === "query") return cleanQuery(answer);
  const tags = cleanTags(answer);
  return tags.length ? tags : undefined;
}
