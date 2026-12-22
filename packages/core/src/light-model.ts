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

/** The most tokens the model may answer per job: a title, a few tags or a short query never need more. */
export const LIGHT_MAX_TOKENS: Record<LightKind, number> = { title: 24, tags: 32, query: 48 };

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
  const answer = await o.ask({ system: SYSTEM[o.kind], user: text, signal: o.signal, maxTokens: LIGHT_MAX_TOKENS[o.kind] }).catch(() => undefined);
  if (!answer) return undefined;
  if (o.kind === "title") return cleanTitle(answer);
  if (o.kind === "query") return cleanQuery(answer);
  const tags = cleanTags(answer);
  return tags.length ? tags : undefined;
}

/** The light-job switches (config `light`): each job is off unless its own switch is on. */
export interface LightSettings {
  /** A better chat title after the first message. */
  on?: boolean;
  /** Topic tags for a saved chat after its first message (searchable in the chat search). */
  tags?: boolean;
  /** A long knowledge-base question rewritten as a short search query first. */
  query?: boolean;
  /** Calls per hour, all jobs together (default {@link LIGHT_PER_HOUR}). */
  perHour?: number;
  /** A fast non-reasoning model on an OpenAI-compatible server, used instead of the local one when set. */
  external?: { baseUrl: string; model: string; apiKey?: string };
}

/**
 * Whether a job's switch is on.
 *
 * @param s - The settings (undefined: all off).
 * @param kind - The job.
 */
export function lightSwitchOn(s: LightSettings | undefined, kind: LightKind): boolean {
  return kind === "title" ? s?.on === true : kind === "tags" ? s?.tags === true : s?.query === true;
}

/** Fewest words a knowledge question needs before it is worth rewriting (keywords are searched as typed). */
export const REWRITE_MIN_WORDS = 6;

/**
 * Whether a search question is long enough to be rewritten: a sentence, not a few keywords.
 *
 * @param q - The question as typed.
 */
export function worthRewriting(q: string): boolean {
  return q.trim().split(/\s+/).filter(Boolean).length >= REWRITE_MIN_WORDS;
}

/** Why the last call did not run (for the status line). */
export type LightSkip = "off" | "no-model" | "game" | "ceiling";

/**
 * The light jobs with their switches, the shared hourly ceiling and the game rule, in one place for every caller (chat
 * titles and tags in conversations.ts, the knowledge search route). Nothing is loaded here: the model is the distill
 * call's, which starts the small model at first use and stops it when the call ends (models stay closed otherwise).
 */
export class LightJobs {
  private ceiling?: LightCeiling;
  private ceilingSize = 0;
  private stamps: number[] = [];
  /** Why the last job did not run, if it did not. */
  lastSkip?: LightSkip;

  /**
   * @param d.ask - The small model's call; undefined when none is set up (no worker copy, for example).
   * @param d.settings - The switches, read on every call (Settings change them live).
   * @param d.gameRunning - True while a game runs: no model is loaded then, the caller keeps what it has.
   * @param d.now - The clock (tests pass their own).
   */
  constructor(private readonly d: { ask: () => DistillAsk | undefined; settings: () => LightSettings | undefined; gameRunning: () => boolean | Promise<boolean>; now?: () => number; external?: (e: NonNullable<LightSettings["external"]>) => DistillAsk }) {}

  /**
   * Runs one job when its switch is on, a model is set up, no game runs and the hour's ceiling allows it.
   *
   * @param kind - The job.
   * @param text - What to work on.
   * @param signal - Stops it (default: one minute).
   * @returns The cleaned answer, or undefined (the caller keeps what it had).
   */
  async run(kind: "title" | "query", text: string, signal?: AbortSignal): Promise<string | undefined>;
  /** The tags job (see the overload above): up to 5 tags. */
  async run(kind: "tags", text: string, signal?: AbortSignal): Promise<string[] | undefined>;
  /** Implementation of the overloads above. */
  async run(kind: LightKind, text: string, signal: AbortSignal = AbortSignal.timeout(60_000)): Promise<string | string[] | undefined> {
    const s = this.d.settings();
    const ext = s?.external;
    const ask = ext && this.d.external ? this.d.external(ext) : this.d.ask();
    const skip = (why: LightSkip) => ((this.lastSkip = why), undefined);
    if (!lightSwitchOn(s, kind)) return skip("off");
    if (!ask) return skip("no-model");
    if (await Promise.resolve(this.d.gameRunning()).catch(() => true)) return skip("game");
    const size = s?.perHour ?? LIGHT_PER_HOUR;
    // A new hourly size from Settings starts a new ceiling that keeps the calls already made this hour.
    if (!this.ceiling || this.ceilingSize !== size) {
      this.ceiling = new LightCeiling(size, this.d.now);
      this.ceilingSize = size;
      for (let i = 0; i < this.usedThisHour(); i++) this.ceiling.take();
    }
    if (!this.ceiling.take()) return skip("ceiling");
    this.stamps.push((this.d.now ?? Date.now)());
    // The ceiling was taken above, so lightJob gets an open one for this single call.
    const once = new LightCeiling(1, this.d.now);
    this.lastSkip = undefined;
    return kind === "tags" ? lightJob({ ask, ceiling: once, kind, text, signal }) : lightJob({ ask, ceiling: once, kind, text, signal });
  }

  /** @returns How many light calls were made in the last hour (for Settings). */
  usedThisHour(): number {
    const t = (this.d.now ?? Date.now)();
    this.stamps = this.stamps.filter((x) => t - x < 3_600_000);
    return this.stamps.length;
  }
}
