/**
 * Quick answers (`kesher_ask`, task r-20261213-13): one prompt in, one short text answer out, for outside agents that
 * need a single decision (first user: the AI players of the Bootkeh test game). No branch, no files, no task inbox
 * entry: a GhostCLI task that changes no file counts as failed and is retried, and a one-word answer took over 6
 * minutes that way.
 *
 * - Model choice ({@link QuickAsk.pick}): `local` only while local models are allowed (no game running, and the
 *   autonomous hours, except the small quick-answer model of `quickAsk.localModel`, which may also run in the daytime:
 *   Roee, 14.12, for the Bootkeh simulations); `auto` takes the local model then, else the cloud list in order (the free cloud pool, which itself
 *   falls through Zhipu GLM-4-Flash and the other free chat providers, then GhostCLI chat). A local model is never
 *   loaded outside the allowed hours.
 * - A model is tried only before it answered: an error moves to the next one; a timeout ends the ask ({@link
 *   QUICK_ASK_LIMITS.timeoutMs}, the caller may set its own), so the caller may try once more. Text never comes from two models.
 * - At most {@link QUICK_ASK_LIMITS.cloudParallel} asks at once on cloud models, one at a time on the local model;
 *   more wait in line (up to {@link QUICK_ASK_LIMITS.queueWaitMs}; the wait does not count toward the timeout).
 * - Counted per UTC day, apart from tasks ({@link QuickAsk.quota}: a row of the Quotas view).
 */
import type { ModelTurn } from "@kesher/agent";
import { trainingRiskOf, type ProviderQuota } from "@kesher/shared";
import { isFreeCloudModel } from "./free-cloud.js";
import { routePhoneQuestion, type PhoneRouteState } from "./phone-route.js";
import { codeHeldBack } from "./privacy-guard.js";

/**
 * The limits of one ask. The local API's callers (the Bootkeh simulation: 8 players and a storyteller, each with its
 * notebook, the rules and the day's history) need room: Roee's list of 14.12.
 */
export const QUICK_ASK_LIMITS = {
  /** The prompt and the optional system text, in characters (32K tokens is about 120K characters). */
  promptChars: 120_000,
  systemChars: 40_000,
  /** The answer's own room in tokens (thinking has its own on top): the default and the most a caller may ask for. */
  maxTokens: 1500,
  maxTokensCap: 8000,
  /** The most tokens a local model may think, by `think` (then it must answer; without a cap a 9B thought 6000+ tokens). */
  thinkBudget: { low: 1000, high: 2500 },
  /** The most thinking a caller may set (`thinkTokens`). */
  thinkTokensCap: 16_000,
  /** A JSON schema the answer must follow, as JSON text, in characters. */
  schemaChars: 8000,
  /** The answer's text, in characters (the connector cuts its own to CONNECTOR_LIMITS.answerChars). */
  answerChars: 40_000,
  /** How long the model may take once it started (ms): the default, with thinking, and the most a caller may set. */
  timeoutMs: 120_000,
  thinkTimeoutMs: 240_000,
  timeoutCapMs: 600_000,
  /** How long an ask may wait in line for the model before it gives up (ms); the wait is not part of the timeout. */
  queueWaitMs: 15 * 60_000,
  /** Asks running at once on cloud models, and on the local model (more wait in line, never refused). */
  cloudParallel: 4,
  localParallel: 1,
  /** Asks running at once on one named provider (prefer "<provider>": its own line; its task work never waits for it). */
  namedParallel: 2,
} as const;

/** The longest one-off "large models in the daytime" (ms): 12 hours, so it never stays on by accident. */
export const QUICK_LARGE_MAX_MS = 12 * 60 * 60_000;

/**
 * When a one-off "large model in the daytime" turned on now ends: a clock time ("HH:MM", today, or tomorrow when it
 * has passed) or a number of hours. Never more than {@link QUICK_LARGE_MAX_MS} ahead.
 *
 * @param now - The PC's time.
 * @param o.until - A clock time on the PC, "HH:MM".
 * @param o.hours - Hours from now.
 * @returns The end (ms), or why it cannot be.
 */
export function quickLargeEnd(now: Date, o: { until?: string; hours?: number }): number | { error: string } {
  if (o.hours !== undefined) {
    if (!(o.hours > 0) || o.hours * 3_600_000 > QUICK_LARGE_MAX_MS) return { error: "hours must be above 0 and at most 12." };
    return now.getTime() + Math.round(o.hours * 3_600_000);
  }
  const m = /^(\d{1,2}):(\d{2})$/.exec(o.until?.trim() ?? "");
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return { error: 'until must be a clock time, "HH:MM".' };
  const end = new Date(now);
  end.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (end.getTime() <= now.getTime()) end.setDate(end.getDate() + 1);
  if (end.getTime() - now.getTime() > QUICK_LARGE_MAX_MS) return { error: `${o.until} is more than 12 hours from now (it is ${hhmm(now.getTime())} on the PC).` };
  return end.getTime();
}

/** A time as "HH:MM" on the PC's clock. */
export const hhmm = (ms: number): string => new Date(ms).toTimeString().slice(0, 5);

/**
 * Shows or changes the end of the daytime allowance for large local quick-answer models.
 *
 * @param settings - The live quick-answer settings.
 * @param save - Persists the settings after a change.
 * @param action - Show the status, turn the allowance on, or turn it off.
 * @param end - The end as a PC clock time or a number of hours for the on action.
 * @returns The status or why it could not be changed.
 */
export async function changeQuickLarge(settings: { largeUntil?: number | undefined }, save: () => Promise<void>, action: "status" | "on" | "off", end?: { until?: string; hours?: number }): Promise<{ ok: boolean; text: string }> {
  const now = Date.now();
  const on = (settings.largeUntil ?? 0) > now;
  if (action === "off") {
    delete settings.largeUntil;
    await save();
    return { ok: true, text: on ? "Turned off: large local models answer only 23:00-08:00 again." : "It was already off (large local models answer only 23:00-08:00)." };
  }
  if (action === "on") {
    const until = quickLargeEnd(new Date(now), end ?? {});
    if (typeof until !== "number") return { ok: false, text: until.error };
    settings.largeUntil = until;
    await save();
    return { ok: true, text: `On: a large local model may answer in the daytime until ${hhmm(until)} (PC time), then it turns itself off. Never while a game plays.` };
  }
  return { ok: true, text: on ? `On until ${hhmm(settings.largeUntil!)} (PC time); it turns itself off then. Never while a game plays.` : "Off: large local models answer only 23:00-08:00 (small ones any time)." };
}

/** The biggest GGUF file that counts as a small model (may answer in the daytime): 8 GiB. */
export const QUICK_SMALL_MAX_BYTES = 8 * 1024 ** 3;

/**
 * Whether the local quick-answer model may run now (Roee, 14.12): never while a game runs; a small model (its file up
 * to {@link QUICK_SMALL_MAX_BYTES}) at any hour when `daytime` is on; any other local model only in the autonomous hours.
 *
 * @param o.game - A game runs on the PC (or blocks local models).
 * @param o.inWindow - Now is inside the autonomous hours.
 * @param o.bytes - The model file's size (undefined: unknown, so not small).
 * @param o.daytime - The setting that lets a small model run outside the hours.
 * @param o.largeNow - Roee's one-off "large models in the daytime" is on now (it ends by itself; never during a game).
 * @returns True when it may run.
 */
export function quickLocalAllowed(o: { game: boolean; inWindow: boolean; bytes?: number; daytime: boolean; largeNow?: boolean }): boolean {
  if (o.game) return false;
  if (o.inWindow || o.largeNow) return true;
  return o.daytime && o.bytes !== undefined && o.bytes > 0 && o.bytes <= QUICK_SMALL_MAX_BYTES;
}

/**
 * Where an ask may go: `auto` (local when allowed, else cloud), `local` (only local), `cloud` (never local), or one
 * provider by name (`codex`, `claude`, `ghostcli`, `gemini`, `opencode-go`, `nvidia-nim`, `freecloud`, …): only that
 * one, low reasoning, its own daily cap, never in its task work's way (Roee 14.12: every provider answers quick asks).
 */
export type AskPrefer = "auto" | "local" | "cloud" | (string & {});

/** A provider name for prefer (lower case, digits and dashes). */
const PROVIDER_NAME = /^[a-z][a-z0-9-]{1,39}$/;

/** What a named provider gets for one ask (see {@link QuickAskDeps.named}). */
export interface NamedAsk {
  system?: string;
  prompt: string;
  /** The schema line for a model that is told the schema in words (empty without one). */
  schemaLine: string;
  /** Low unless the caller asked for thinking. */
  effort: "low" | "medium";
  maxTokens: number;
  temperature?: number;
  signal: AbortSignal;
}

/** A named provider, ready for one ask: the model it will use and how to run it. */
export interface NamedRunner {
  model: string;
  run: (a: NamedAsk) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
}

/** One ask, already checked ({@link parseAsk}). */
export interface AskInput {
  prompt: string;
  system?: string;
  maxTokens: number;
  prefer: AskPrefer;
  /** A JSON schema the answer must follow: a local model is held to it, a cloud model is told it in the system text. */
  schema?: Record<string, unknown>;
  /** Thinking before the answer (a reasoning model only; off when unset): more tokens and time, a better answer. */
  think?: AskThink;
  /** Thinking's own room in tokens (default by `think`), on top of `maxTokens`. */
  thinkTokens?: number;
  /** Sampling temperature (0–2); unset: the model's default. */
  temperature?: number;
  /** How long the model may take once it started (ms); unset: 2 minutes, 4 with thinking. */
  timeoutMs?: number;
  /** Where the local model runs for this ask (graphics card or processor); unset: the setting's. */
  device?: "gpu" | "cpu";
  /** Which local model file answers this ask (its name or path, one KesherAI lists); unset: the setting's. */
  model?: string;
  /**
   * Set when a code chat asks (never by {@link parseAsk}, so outside callers cannot): the question may hold the
   * folder's code, so it reaches a service that may train only with the folder's yes (code-consent.ts).
   */
  code?: AskCode;
}

/** The code folder an ask comes from, and whether no one watches the run. */
export interface AskCode {
  folder: string;
  unattended: boolean;
}

/** Why this ask may not go to this model (its code folder did not allow training), or undefined when it may. */
function codeRefusal(modelId: string, code: AskCode | undefined): string | undefined {
  // As for a chat's own turns (model-turn.ts): services that may train, and every free cloud one.
  if (!code || !(trainingRiskOf(modelId) || isFreeCloudModel(modelId)) || !codeHeldBack(modelId, code.folder, code.unattended)) return undefined;
  const service = modelId.split("/")[0];
  return `${service} may train on what it is sent, and this folder's code was not allowed to go to it, so nothing was sent. / ${service} עשוי להתאמן, ולא אישרת זאת לקוד של התיקייה, ולכן לא נשלח דבר.`;
}

/** How much a reasoning model may think before it answers. */
export type AskThink = "low" | "high";

/** An ask's answer: the text, the model that wrote it and how long it took; or why there is none. */
export type AskResult = { ok: true; text: string; model: string; ms: number } | { ok: false; error: string; ms: number };

/** The caller's choice of local model for one ask: the device and a model file (name or path); unset: the setting's. */
export interface LocalChoice {
  device?: "gpu" | "cpu";
  model?: string;
}

/** What {@link QuickAsk} needs from the server. */
export interface QuickAskDeps {
  /** True while a local model may run now (the autonomous hours, no game running). */
  localAllowed: (modelId?: string) => boolean | Promise<boolean>;
  /** The local chat model's id, when one is set up. */
  localModel: (choice?: LocalChoice) => string | { error: string } | undefined | Promise<string | { error: string } | undefined>;
  /** The cloud chat models to try, in order (each a registry id). */
  cloudModels: () => string[];
  /** A cloud model's provider whose quota is out now (its name), else undefined; such a model is skipped for a phone question. */
  cloudQuotaOut?: (id: string) => string | undefined;
  /**
   * One provider by name (prefer "<provider>"): its runner, or why it may not answer now (unknown, off, signed out, its
   * limit or quota reached; `used` is today's count of its quick answers). `model` is the caller's model of that
   * provider, unset: a quick one it picks. Absent: only auto, local and cloud work.
   */
  named?: (provider: string, o: { model?: string; used: number }) => Promise<NamedRunner | { error: string }>;
  /**
   * prefer "phone" (r-20261220-19): what is available for a question from the phone ({@link routePhoneQuestion}): the
   * state, and the registry ids of the CPU and GPU models. Absent: "phone" acts as `cloud`.
   */
  phone?: () => Promise<{ state: Omit<PhoneRouteState, "providers">; cpuId?: string; gpuId?: string }>;
  /** How many asks the local model answers at once (its llama.cpp slots); unset: one. */
  localSlots?: (modelId?: string) => number;
  /** The model's turn (model-turn.ts `modelTurnFor`). */
  turn: (modelId: string, think?: AskThink) => ModelTurn;
  /** The clock (a fake in tests). */
  now?: () => number;
  /** One line to the app's log (never the prompt or the answer). */
  log?: (line: string) => void;
}

/**
 * The model a named provider answers a quick ask with: the caller's (`<provider>/<model>` or the bare name) when the
 * provider has it, else a quick one (flash-lite, flash, haiku, mini, small, lite, nano), else its first.
 *
 * @param provider - The provider's name.
 * @param ids - Its chat models (`<provider>/…` registry ids).
 * @param want - The caller's model, if any.
 * @returns The model id, or why none.
 */
export function pickQuickModel(provider: string, ids: readonly string[], want?: string): { id: string } | { error: string } {
  const mine = ids.filter((id) => id.startsWith(`${provider}/`));
  if (!mine.length) return { error: `${provider} has no chat model set up here.` };
  if (want) {
    const full = want.startsWith(`${provider}/`) ? want : `${provider}/${want}`;
    const hit = mine.find((id) => id === full) ?? mine.find((id) => id.endsWith(`/${want}`));
    return hit ? { id: hit } : { error: `${provider} has no model "${want.slice(0, 80)}" (GET /v1/models lists them).` };
  }
  for (const k of ["flash-lite", "flash", "haiku", "mini", "small", "lite", "nano"]) {
    const hit = mine.find((id) => id.toLowerCase().includes(k) && !/tts|embed|image|audio|vision-only/i.test(id));
    if (hit) return { id: hit };
  }
  return { id: mine[0]! };
}

/** Control characters other than line breaks and tabs become spaces. */
const clean = (s: string): string => s.replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : " "));

/**
 * Checks an ask's arguments.
 *
 * @param x - Untrusted arguments: prompt (required), system, maxTokens (the answer's room), prefer, schema (a JSON
 *   schema object), think (low/high), thinkTokens (thinking's room), temperature (0–2), timeoutSec (how long the model
 *   may take), device (gpu/cpu) and model (a local model's name or path) for the local model.
 * @returns The ask, or an error in words.
 */
export function parseAsk(x: unknown): AskInput | { error: string } {
  const L = QUICK_ASK_LIMITS;
  const a = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
  const whole = (v: unknown, lo: number, hi: number): boolean => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
  if (typeof a.prompt !== "string" || !a.prompt.trim()) return { error: `prompt is required (the question, up to ${L.promptChars} characters).` };
  if (a.prompt.length > L.promptChars) return { error: `prompt is longer than ${L.promptChars} characters.` };
  if (a.system !== undefined && typeof a.system !== "string") return { error: "system must be text." };
  if (typeof a.system === "string" && a.system.length > L.systemChars) return { error: `system is longer than ${L.systemChars} characters.` };
  if (a.maxTokens !== undefined && (!Number.isInteger(a.maxTokens) || (a.maxTokens as number) < 1)) return { error: "maxTokens must be a whole number from 1." };
  if (a.prefer !== undefined && (typeof a.prefer !== "string" || !PROVIDER_NAME.test(a.prefer))) return { error: "prefer must be auto, local, cloud or a provider's name (codex, claude, ghostcli, gemini, opencode-go, nvidia-nim, freecloud, …)." };
  if (a.schema !== undefined && (!a.schema || typeof a.schema !== "object" || Array.isArray(a.schema))) return { error: "schema must be a JSON schema object." };
  if (a.schema !== undefined && JSON.stringify(a.schema).length > L.schemaChars) return { error: `schema is longer than ${L.schemaChars} characters.` };
  if (a.think !== undefined && a.think !== "low" && a.think !== "high") return { error: "think must be low or high." };
  if (a.thinkTokens !== undefined && !whole(a.thinkTokens, 100, L.thinkTokensCap)) return { error: `thinkTokens must be a whole number from 100 to ${L.thinkTokensCap}.` };
  if (a.temperature !== undefined && !(typeof a.temperature === "number" && a.temperature >= 0 && a.temperature <= 2)) return { error: "temperature must be a number from 0 to 2." };
  if (a.timeoutSec !== undefined && !whole(a.timeoutSec, 10, L.timeoutCapMs / 1000)) return { error: `timeoutSec must be a whole number from 10 to ${L.timeoutCapMs / 1000}.` };
  if (a.device !== undefined && a.device !== "gpu" && a.device !== "cpu") return { error: "device must be gpu or cpu." };
  if (a.model !== undefined && (typeof a.model !== "string" || !a.model.trim() || a.model.length > 500)) return { error: "model must be a model's name: a local one (GET /v1/ask/models lists them), or one of the named provider's." };
  const named = typeof a.prefer === "string" && a.prefer !== "auto" && a.prefer !== "local" && a.prefer !== "cloud";
  if (a.device !== undefined && (a.prefer === "cloud" || named)) return { error: `device chooses where the local model runs: not with prefer ${String(a.prefer)}.` };
  if (a.model !== undefined && a.prefer === "cloud") return { error: "model chooses a local model or a named provider's model: not with prefer cloud." };
  // thinkTokens alone turns thinking on (high).
  const think = (a.think as AskThink | undefined) ?? (a.thinkTokens !== undefined ? "high" : undefined);
  const system = typeof a.system === "string" ? clean(a.system).trim() : "";
  return {
    prompt: clean(a.prompt).trim(),
    ...(system ? { system } : {}),
    maxTokens: Math.min((a.maxTokens as number | undefined) ?? L.maxTokens, L.maxTokensCap),
    prefer: (a.prefer as AskPrefer | undefined) ?? "auto",
    ...(a.schema ? { schema: a.schema as Record<string, unknown> } : {}),
    ...(think ? { think } : {}),
    ...(a.thinkTokens !== undefined ? { thinkTokens: a.thinkTokens as number } : {}),
    ...(a.temperature !== undefined ? { temperature: a.temperature as number } : {}),
    ...(a.timeoutSec !== undefined ? { timeoutMs: (a.timeoutSec as number) * 1000 } : {}),
    ...(a.device !== undefined ? { device: a.device as "gpu" | "cpu" } : {}),
    ...(typeof a.model === "string" ? { model: a.model.trim() } : {}),
  };
}

/** A line of waiting asks with a fixed number of places. */
class Lane {
  private busy = 0;
  private readonly waiting: Array<() => void> = [];

  /** @param size - How many may run at once (read at each ask: the local model's slots can change). */
  constructor(private readonly size: number | (() => number)) {}

  /**
   * Waits for a place (or gives up when the signal aborts) and returns the function that frees it.
   *
   * @param signal - Aborts the wait.
   */
  async take(signal: AbortSignal): Promise<() => void> {
    if (this.busy >= Math.max(1, typeof this.size === "number" ? this.size : this.size())) {
      await new Promise<void>((resolve, reject) => {
        const go = (): void => {
          signal.removeEventListener("abort", stop);
          resolve();
        };
        const stop = (): void => {
          const i = this.waiting.indexOf(go);
          if (i >= 0) this.waiting.splice(i, 1);
          reject(new Error("timeout"));
        };
        this.waiting.push(go);
        signal.addEventListener("abort", stop, { once: true });
      });
    } else this.busy++;
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.busy--;
    };
  }
}

/** Today's counts (UTC day). */
interface DayCounts {
  day: string;
  asks: number;
  done: number;
  failed: number;
  timeouts: number;
  msTotal: number;
  lastModel?: string;
  /** Asks each named provider answered or tried (their daily caps). */
  named: Record<string, number>;
}

/** Takes the reasoning out of an answer (`<think>…</think>`), as ask_model does. */
const noThink = (s: string): string => s.replace(/<think>[\s\S]*?<\/think>\s*/g, "").replace(/^[\s\S]*?<\/think>\s*/, "").trim();

/**
 * A cloud model's JSON answer without the code fence some models put around it.
 *
 * @param s - The answer.
 * @returns The JSON text inside a ```json fence, else the answer as it is.
 */
export function jsonOnly(s: string): string {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(s.trim());
  return fenced ? fenced[1]!.trim() : s;
}

/**
 * Runs quick answers on this PC.
 */
export class QuickAsk {
  private readonly cloud = new Lane(QUICK_ASK_LIMITS.cloudParallel);
  /** One line per named provider. */
  private readonly namedLanes = new Map<string, Lane>();
  /** One line per local engine (the graphics card's and the processor's run apart). */
  private readonly locals = new Map<string, Lane>();
  private laneFor(id: string): Lane {
    // `quickask|gpu|<file>`: one line per device, whatever the file; another local id: one per provider.
    const key = id.startsWith("quickask|") ? id.split("|").slice(0, 2).join("|") : (id.split("/")[0] ?? id);
    let lane = this.locals.get(key);
    if (!lane) this.locals.set(key, (lane = new Lane(() => this.deps.localSlots?.(id) ?? QUICK_ASK_LIMITS.localParallel)));
    return lane;
  }
  private counts: DayCounts = { day: "", asks: 0, done: 0, failed: 0, timeouts: 0, msTotal: 0, named: {} };
  private readonly now: () => number;

  /**
   * @param deps - The models and the rules.
   * @param timeoutMs - How long one ask may take (short in tests).
   * @param thinkTimeoutMs - How long an ask with thinking on may take.
   * @param queueWaitMs - How long an ask may wait in line.
   */
  constructor(
    private readonly deps: QuickAskDeps,
    private readonly timeoutMs: number = QUICK_ASK_LIMITS.timeoutMs,
    private readonly thinkTimeoutMs: number = QUICK_ASK_LIMITS.thinkTimeoutMs,
    private readonly queueWaitMs: number = QUICK_ASK_LIMITS.queueWaitMs,
  ) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * The models an ask may go to, in order, with the lane of each.
   *
   * @param prefer - Where the caller wants it to go.
   * @param choice - The caller's device and model, when it chose them.
   * @returns The models; empty when none may answer now (with the reason).
   */
  async pick(prefer: AskPrefer, choice: LocalChoice = {}): Promise<{ models: Array<{ id: string; local: boolean }>; why?: string }> {
    const got = prefer === "cloud" ? undefined : await this.deps.localModel(choice);
    // A model or device the caller named that cannot be had is an error, not a quiet move to the cloud.
    if (got && typeof got === "object") return { models: [], why: got.error };
    const localId = got;
    const localOk = prefer !== "cloud" && !!localId && (await Promise.resolve(this.deps.localAllowed(localId)).catch(() => false));
    if (localId && !localOk && (choice.model || choice.device)) return { models: [], why: "The chosen local model may not run now (never while a game runs; a large model only in the allowed hours, or after Settings › Connector › Quick answers › 'Large model in the daytime')." };
    if (prefer === "local") return localOk ? { models: [{ id: localId!, local: true }] } : { models: [], why: localId ? "The local model may not run now (never while a game runs; a large model only in the allowed hours, or after Settings › Connector › Quick answers › 'Large model in the daytime'). Use prefer auto or cloud." : "No local chat model is set up." };
    if (localOk) return { models: [{ id: localId!, local: true }] };
    const cloud = [...new Set(this.deps.cloudModels().filter(Boolean))];
    return cloud.length ? { models: cloud.map((id) => ({ id, local: false })) } : { models: [], why: "No cloud chat model is set up (Settings › Free cloud helpers, or GhostCLI)." };
  }

  /**
   * The models a phone question may go to ({@link routePhoneQuestion}): the CPU model, the GPU model only when already
   * loaded, else the cloud list; never a local model while a game runs.
   *
   * @returns The models (none: why) and the route's reason.
   */
  async pickPhone(): Promise<{ models: Array<{ id: string; local: boolean }>; why?: string; reason: string }> {
    const p = await this.deps.phone?.().catch(() => undefined);
    const all = [...new Set(this.deps.cloudModels().filter(Boolean))];
    // A provider whose quota is out is skipped, and the reason says so.
    const quotaOut = [...new Set(all.map((id) => this.deps.cloudQuotaOut?.(id)).filter((x): x is string => !!x))];
    const cloud = all.filter((id) => !this.deps.cloudQuotaOut?.(id)).map((id) => ({ id, local: false }));
    const out = quotaOut.length ? `quota out: ${quotaOut.join(", ")}` : "";
    if (!p) return { models: cloud, reason: out ? `provider; ${out}` : "provider", ...(cloud.length ? {} : { why: all.length ? `No cloud model with quota left (${out}).` : "No cloud chat model is set up (Settings › Free cloud helpers, or GhostCLI)." }) };
    const r = routePhoneQuestion({ ...p.state, providers: cloud.length, quotaOut });
    const local = r.to === "cpu" ? p.cpuId : r.to === "gpu" ? p.gpuId : undefined;
    // A local choice that fails hands over to the providers (the loop moves on before any text came out).
    const models = local ? [{ id: local, local: true }, ...cloud] : r.to === "provider" ? cloud : [];
    return { models, reason: r.reason, ...(models.length ? {} : { why: `No model can answer a phone question now: ${r.reason}.` }) };
  }

  /**
   * One ask: the first model that answers, within the time limit.
   *
   * @param input - The checked ask.
   * @returns The text, the model and the time; or an error (`timeout` when the time ran out).
   */
  async ask(input: AskInput): Promise<AskResult> {
    const start = this.now();
    const ms = (): number => Math.max(0, this.now() - start);
    if (input.prefer !== "auto" && input.prefer !== "local" && input.prefer !== "cloud" && input.prefer !== "phone") return this.askNamed(input, input.prefer, start);
    const phone = input.prefer === "phone" ? await this.pickPhone() : undefined;
    const { models, why } = phone ?? await this.pick(input.prefer, { ...(input.device ? { device: input.device } : {}), ...(input.model ? { model: input.model } : {}) });
    if (!models.length) return this.note({ ok: false, error: why ?? "No model can answer now.", ms: ms() });
    // Waiting in line has its own limit; the model's time starts when it takes the ask (Roee 14.12: never refuse, queue).
    const queue = new AbortController();
    const queueTimer = setTimeout(() => queue.abort(), this.queueWaitMs);
    queueTimer.unref?.();
    const ctl = new AbortController();
    const runMs = Math.min(input.timeoutMs ?? (input.think ? this.thinkTimeoutMs : this.timeoutMs), QUICK_ASK_LIMITS.timeoutCapMs);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const budget = input.think ? (input.thinkTokens ?? QUICK_ASK_LIMITS.thinkBudget[input.think]) : 0;
    const schemaLine = input.schema ? `Answer with JSON only (no other text), following this JSON schema: ${JSON.stringify(input.schema)}` : "";
    const messagesFor = (local: boolean) => {
      // A local llama.cpp model is held to the schema by its grammar; a cloud model is told it.
      const system = [input.system ?? "", local ? "" : schemaLine].filter(Boolean).join("\n\n");
      return [...(system ? [{ role: "system" as const, content: system }] : []), { role: "user" as const, content: input.prompt }];
    };
    let last = "";
    try {
      for (const m of models) {
        if (ctl.signal.aborted || queue.signal.aborted) break;
        let free: (() => void) | undefined;
        try {
          free = await (m.local ? this.laneFor(m.id) : this.cloud).take(AbortSignal.any([queue.signal, ctl.signal]));
          // Read after the wait in line, so an answer changed meanwhile applies.
          const refused = codeRefusal(m.id, input.code);
          if (refused) {
            last = refused;
            continue;
          }
          if (!timer) {
            timer = setTimeout(() => ctl.abort(), runMs);
            timer.unref?.();
          }
          const held = m.local && !!input.schema;
          // Thinking has its own room on top of the answer's, so it never eats the answer (Roee 14.12, item 1).
          const r = await abortable(this.deps.turn(m.id, input.think)({ messages: messagesFor(m.local), tools: [], maxTokens: input.maxTokens + budget, ...(budget && m.local ? { thinkingBudget: budget } : {}), ...(input.temperature !== undefined ? { temperature: input.temperature } : {}), ...(held ? { jsonSchema: { name: "answer", schema: input.schema! } } : {}) }, ctl.signal, () => undefined), ctl.signal);
          const call = held ? r.toolCalls[0] : undefined;
          const text = (call ? JSON.stringify(call.arguments) : input.schema ? jsonOnly(noThink(r.text)) : noThink(r.text)).slice(0, QUICK_ASK_LIMITS.answerChars);
          if (!text) {
            last = `${m.id} gave an empty answer`;
            continue;
          }
          // The route's reason rides on the "answered by" label (phone questions).
          return this.note({ ok: true, text, model: phone?.reason ? `${m.id} (${phone.reason})` : m.id, ms: ms() });
        } catch (e) {
          if (ctl.signal.aborted || queue.signal.aborted) break;
          last = ((e as Error).message || "error").slice(0, 160);
          this.deps.log?.(`Quick answer: ${m.id} failed (${last.slice(0, 80)}); trying the next model`);
        } finally {
          free?.();
        }
      }
      if (ctl.signal.aborted) return this.note({ ok: false, error: "timeout", ms: ms() });
      if (queue.signal.aborted) return this.note({ ok: false, error: "timeout: waited in line too long", ms: ms() });
      return this.note({ ok: false, error: `No model answered: ${last || "unknown"}`.slice(0, 280), ms: ms() });
    } finally {
      clearTimeout(timer);
      clearTimeout(queueTimer);
    }
  }

  /**
   * One ask on one named provider (prefer "<provider>"): its own line (two at a time; its task work never waits for
   * it), low reasoning (medium with `think`), only that provider (no other model answers instead).
   */
  private async askNamed(input: AskInput, provider: string, start: number): Promise<AskResult> {
    const ms = (): number => Math.max(0, this.now() - start);
    if (!this.deps.named) return this.note({ ok: false, error: `${provider} cannot answer quick asks in this KesherAI.`, ms: ms() });
    const c = this.today();
    const got = await this.deps.named(provider, { ...(input.model ? { model: input.model } : {}), used: c.named[provider] ?? 0 }).catch((e: unknown) => ({ error: ((e as Error).message || "error").slice(0, 200) }));
    if ("error" in got) return this.note({ ok: false, error: got.error, ms: ms() });
    let lane = this.namedLanes.get(provider);
    if (!lane) this.namedLanes.set(provider, (lane = new Lane(QUICK_ASK_LIMITS.namedParallel)));
    const queue = new AbortController();
    const queueTimer = setTimeout(() => queue.abort(), this.queueWaitMs);
    queueTimer.unref?.();
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let free: (() => void) | undefined;
    try {
      free = await lane.take(queue.signal);
      clearTimeout(queueTimer);
      const refused = codeRefusal(got.model, input.code);
      if (refused) return this.note({ ok: false, error: refused, ms: ms() });
      timer = setTimeout(() => ctl.abort(), Math.min(input.timeoutMs ?? (input.think ? this.thinkTimeoutMs : this.timeoutMs), QUICK_ASK_LIMITS.timeoutCapMs));
      timer.unref?.();
      c.named[provider] = (c.named[provider] ?? 0) + 1;
      const schemaLine = input.schema ? `Answer with JSON only (no other text), following this JSON schema: ${JSON.stringify(input.schema)}` : "";
      const r = await abortable(got.run({ ...(input.system ? { system: input.system } : {}), prompt: input.prompt, schemaLine, effort: input.think ? "medium" : "low", maxTokens: input.maxTokens, ...(input.temperature !== undefined ? { temperature: input.temperature } : {}), signal: ctl.signal }), ctl.signal);
      if (!r.ok) return this.note({ ok: false, error: r.error.slice(0, 280), ms: ms() });
      const out = (input.schema ? jsonOnly(noThink(r.text)) : noThink(r.text)).trim().slice(0, QUICK_ASK_LIMITS.answerChars);
      return this.note(out ? { ok: true, text: out, model: got.model, ms: ms() } : { ok: false, error: `${got.model} gave an empty answer`, ms: ms() });
    } catch {
      return this.note({ ok: false, error: !free ? "timeout: waited in line too long" : "timeout", ms: ms() });
    } finally {
      ctl.abort();
      free?.();
      clearTimeout(timer);
      clearTimeout(queueTimer);
    }
  }

  /**
   * Today's quick answers as a row of the Quotas view (counted apart from tasks).
   *
   * @returns The row; undefined before the first ask of the day.
   */
  quota(): ProviderQuota | undefined {
    const c = this.today();
    if (!c.asks) return undefined;
    return {
      id: "quick-ask",
      kind: "free",
      group: "chat",
      name: "Quick answers (kesher_ask)",
      state: "ok",
      bars: [],
      today: { runs: c.asks, done: c.done, failed: c.failed + c.timeouts },
      ...(c.done ? { avgMinutes: Math.round((c.msTotal / c.done / 60_000) * 100) / 100 } : {}),
      ...(c.lastModel ? { model: c.lastModel } : {}),
    };
  }

  /** Today's counts, started again on a new UTC day. */
  private today(): DayCounts {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (this.counts.day !== day) this.counts = { day, asks: 0, done: 0, failed: 0, timeouts: 0, msTotal: 0, named: {} };
    return this.counts;
  }

  /** Counts an ask and logs one line (model, time, outcome; never the prompt or the answer). */
  private note(r: AskResult): AskResult {
    const c = this.today();
    c.asks++;
    if (r.ok) {
      c.done++;
      c.msTotal += r.ms;
      c.lastModel = r.model;
    } else if (r.error === "timeout") c.timeouts++;
    else c.failed++;
    this.deps.log?.(`Quick answer: ${r.ok ? `${r.model} in ${r.ms} ms` : `none (${r.error.slice(0, 80)})`}`);
    return r;
  }
}

/** A promise that rejects when the signal aborts (a model that ignores the signal still ends the ask on time). */
function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("timeout"));
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(new Error("timeout"));
    signal.addEventListener("abort", stop, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", stop);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", stop);
        reject(e);
      },
    );
  });
}
