/**
 * The gate (Roee 29.11 13:45–13:48; WORK_LIST "Processor: watch, guard and a small-model team"): a small chat model on
 * the processor, always at hand, that looks at each chat message first.
 * - quick → it answers itself with the light tools (classify.ts, gate-turn.ts); the answer is marked `by: "gate"`;
 * - big → the big model answers as before; when that model is not loaded, an instant "got it — loading X (~40 s)" line;
 * - plan → it writes a step plan (plan.ts) and runs it model after model (plan-runner.ts) while the chat stays free.
 * It can also put the big model's English answer into Hebrew sentence by sentence (`gate.translate`).
 *
 * Everything is behind `gate.on` (off by default): with it off, the chat works exactly as before. The PC side (the CPU
 * pool, the guard, the engine, the chat's tools) comes in as {@link ChatGateDeps}, so this file is tested with fakes.
 */
import type { GatePlanStep, GatePlanUpdate, GateStepResult, GateText } from "@kesher/shared";
import type { GateTurn, ModelTurn } from "@kesher/agent";
import { hasHebrew } from "@kesher/shared";
import type { AskJson } from "../tool-router.js";
import { classifyMessage, lightTools, type GateDecision, type GateRoute } from "./classify.js";
import { gateModelTurn } from "./gate-turn.js";
import { MEDIA_KINDS, type ManifestEntry } from "./manifest.js";
import { askPlan, planOrder, type GatePlan } from "./plan.js";
import { PlanRunner, type GateActionResult, type PlanRunnerDeps, type PlanSnapshot } from "./plan-runner.js";
import { checkStored, type GateStore, type StoredPlan } from "./gate-store.js";
import { translateInput } from "./translate-in.js";

/** Seconds a new plan waits before its first step, so its order can still be changed on the card. */
export const PLAN_START_DELAY_MS = 8000;

/** A plan step scheduled for later (the unified Scheduled list, apps/web chat/ScheduledList.tsx). */
export interface GateScheduled {
  /** The plan's id (one waiting step per plan). */
  id: string;
  chatId: string;
  stepId: string;
  /** What the step makes. */
  title: string;
  kind: GatePlanStep["kind"];
  /** When it starts (ms since 1970); none for "when the game / heavy app closes". */
  due?: number;
  afterFree: boolean;
}

/** The gate's settings (config `gate`). */
export interface GateSettings {
  /** The gate looks at chat messages (off until Roee turns it on). */
  on: boolean;
  /** Its GGUF by file name in the models folder; empty: the router's small model already in the CPU pool. */
  model: string;
  /** Threads for its model (0: the pool's share). */
  threads: number;
  /** Put the big model's answer into Hebrew sentence by sentence when the user wrote Hebrew (off until measured). */
  translate: boolean;
  /** New chats start in gate mode (the picker's "Fast (CPU) · routes"); off until measured. Existing chats are unchanged. */
  defaultForNew: boolean;
}

/** What one chat gives the gate for a plan. */
export interface PlanChat {
  chatId: string;
  /** The models this chat's plan may use (its local chat files and the media tools it has). */
  manifest(): Promise<ManifestEntry[]>;
  /** Loads a chat/code file as the main model (media models are loaded by their tools). */
  loadModel(entry: ManifestEntry, signal: AbortSignal): Promise<void>;
  /** Runs one step through the chat's tool for its kind (or one turn on a coder model). */
  runStep(step: GatePlanStep, inputs: Record<string, GateStepResult>, signal: AbortSignal): Promise<GateStepResult>;
  /** Posts a plan change into the chat. */
  emit(planId: string, update: GatePlanUpdate, text: GateText): void;
}

/** The PC side every plan shares: the heavy-job gate, the guard's readings, unloading. */
export type GatePc = Pick<PlanRunnerDeps, "gate" | "busy" | "freeVramMb" | "ownVramMb" | "freeOwn" | "onBusy"> & {
  /** Unloads the media engines (ComfyUI, the image engine) right after a media step. */
  unloadMedia(): Promise<void>;
  /** Unloads the main chat model (only after a failed chat/code step, to free its memory for the retry). */
  unloadMain(): Promise<void>;
};

/** What the gate needs from the app. */
export interface ChatGateDeps {
  settings(): GateSettings;
  /**
   * The gate model's JSON call; undefined while it has no model (or the CPU pool is off).
   *
   * @param force - A chat in gate mode asks even while the global `gate.on` is off.
   */
  ask(force?: boolean): AskJson | undefined;
  /** The gate model's short name for the picker (the settings' file, else the CPU pool's); undefined: none installed. */
  modelName?(): string | undefined | Promise<string | undefined>;
  /** The gate model's id (for the usage records). */
  modelId(): string;
  /** True while the gate may not run (the full game mode, the processor at its limit). */
  paused(): boolean;
  /**
   * Its model's state now: `ready` (loaded and free), `busy` (loaded, another job on it), `unloaded` (not loaded or
   * still loading). Unset: always treated as ready (tests, and before the pool can tell).
   */
  modelState?(): GateModelState | Promise<GateModelState>;
  /**
   * Loads its model in the background (resolves once it is loaded). `needed`: a message is waiting for it; otherwise it
   * is only a warm-up (the app started, the gate was turned on) and may be skipped (resolves false), as it is while
   * "Keep models loaded" is off (Roee, 7.12: models off unless a job needs them).
   */
  warm?(needed: boolean): Promise<boolean | void>;
  /** The PC side of the plans. */
  pc: GatePc;
  /** Where scheduled plan steps are kept across restarts (none: they live in memory only, as in tests). */
  store?: Pick<GateStore, "load" | "save">;
  /** Translates one sentence into Hebrew (the translator), when there is one. */
  translate?(sentence: string, signal: AbortSignal): Promise<string>;
  /** Time before a plan's first step (ms; default {@link PLAN_START_DELAY_MS}; tests pass 0). */
  planStartDelayMs?: number;
  log?(line: string): void;
}

/** See {@link ChatGateDeps.modelState}. */
export type GateModelState = "ready" | "busy" | "unloaded";

/** The gate's model for the picker; see {@link ChatGate.status}. */
export interface GateStatus {
  model?: string;
  state: GateModelState | "none" | "paused";
}

/** How many recent decisions the gate keeps for GET /api/gate. */
export const RECENT_DECISIONS = 20;

/**
 * One message as the gate handled it (GET /api/gate `recent`, newest last). Never the message itself: only its length.
 * `reason` says why it did not take the small model's route: off, paused, long, unloaded, busy, timeout, parse,
 * error, or (from the chat) skipped: code chat, guest, picture, asked for big. `answer` is how the quick answer went.
 */
export interface GateRecord {
  at: string;
  route: GateRoute;
  reason?: string;
  ms: number;
  chars: number;
  answer?: "answered" | "tool" | "handed over" | "failed";
}

/** A running plan, by its id. */
interface Running {
  chatId: string;
  runner: PlanRunner;
}

/** Below this many seconds of prompt reading no "reading" line is shown (it would flash by). */
export const READING_ACK_MIN_SEC = 8;

/**
 * About how long the engine takes to read a prompt before the first word.
 *
 * @param tokens - The prompt's size in tokens (estimated).
 * @param tps - The engine's last measured reading speed (tokens a second).
 * @returns Whole seconds, or undefined when the speed is unknown.
 */
export function readingSeconds(tokens: number, tps?: number): number | undefined {
  return tps && tps > 0 ? Math.round(tokens / tps) : undefined;
}

/**
 * The line while the loaded model reads the message and the chat before it (no word yet): it says the wait is the
 * reading, not a load (PC, 0.6.526: 90 s with no word, partly a load and partly 18K tokens read at ~495 tokens a second).
 *
 * @param tokens - The prompt's size in tokens (estimated).
 * @param sec - About how long the reading takes.
 * @returns The line in both languages.
 */
export function ackReading(tokens: number, sec: number): GateText {
  const k = tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens);
  return { he: `קורא את ההודעה ואת השיחה (כ-${k} טוקנים, כ-${sec} שנ׳)`, en: `Reading the message and the chat (~${k} tokens, ~${sec} s)` };
}

/**
 * The instant line for a load: "got it — loading X (~N s)".
 *
 * @param model - The model's short name.
 * @param loadSec - About how long the load takes.
 * @returns The line in both languages.
 */
export function ackLoading(model: string, loadSec: number): GateText {
  return { he: `קיבלתי — טוען את ${model} (כ-${loadSec} שנ׳)`, en: `Got it — loading ${model} (~${loadSec} s)` };
}

/**
 * The load's progress line.
 *
 * @param model - The model's short name.
 * @param elapsed - Seconds since the load started.
 * @param loadSec - The estimate.
 * @returns The line in both languages.
 */
export function ackProgress(model: string, elapsed: number, loadSec: number): GateText {
  const left = Math.max(0, loadSec - elapsed);
  return left > 0
    ? { he: `טוען את ${model}… עוד כ-${left} שנ׳`, en: `Loading ${model}… about ${left} s left` }
    : { he: `טוען את ${model}… לוקח יותר מהרגיל`, en: `Loading ${model}… taking longer than usual` };
}

/** The gate; see the file's comment. */
export class ChatGate {
  private readonly plans = new Map<string, Running>();
  private readonly recentList: GateRecord[] = [];

  /** @param deps - See {@link ChatGateDeps}. */
  constructor(private readonly deps: ChatGateDeps) {}

  /**
   * @param force - The chat is in gate mode (its own flag): the global setting does not matter for it.
   * @returns Whether the gate is on (the setting, or `force`) and has a model to ask.
   */
  on(force = false): boolean {
    return (force || this.deps.settings().on) && !!this.deps.ask(force);
  }

  /**
   * What the chat's model picker shows on its "Fast (CPU) · routes" entry: the gate's model and its state.
   * `none`: no small model is installed (or the CPU pool is off), so the entry sends the user to Settings › Computer;
   * `paused`: the full game mode holds it; otherwise the model's own state (`ready`, `busy`, `unloaded` = not loaded
   * or loading).
   *
   * @returns The model's short name (when there is one) and its state.
   */
  async status(): Promise<GateStatus> {
    const model = await Promise.resolve(this.deps.modelName?.()).catch(() => undefined);
    if (!this.deps.ask(true)) return { state: "none", ...(model ? { model } : {}) };
    if (this.deps.paused()) return { state: "paused", ...(model ? { model } : {}) };
    const state = await Promise.resolve(this.deps.modelState?.()).catch(() => "ready" as const);
    return { state: state ?? "ready", ...(model ? { model } : {}) };
  }

  /**
   * Sorts one message: quick, big or plan (big on any doubt or failure).
   *
   * @param text - The user's message.
   * @param signal - The user's Stop.
   * @param force - The chat is in gate mode (works while the global `gate.on` is off).
   * @param travel - The chat has the travel tools (a short travel request is then quick without asking the model).
   * @returns The decision.
   */
  async decide(text: string, signal?: AbortSignal, force = false, travel = false): Promise<GateDecision> {
    const ask = this.deps.ask(force);
    // Its model not loaded yet: loading it inside the sort's budget always ran out (the first message after turning
    // the gate on, found on the PC 29.11). The big model takes this message and the load starts for the next one.
    const state = ask ? await Promise.resolve(this.deps.modelState?.()).catch(() => "ready" as const) : undefined;
    let d: GateDecision;
    if (state === "unloaded") {
      this.warm(force, true);
      d = { route: "big", fellBack: "unloaded", ms: 0 };
    } else if (state === "busy") d = { route: "big", fellBack: "busy", ms: 0 };
    else d = await classifyMessage(text, { ask, paused: () => this.deps.paused(), travel }, signal);
    this.note(d.route, text.length, d.fellBack === "failed" ? d.why ?? "failed" : d.fellBack, d.ms);
    return d;
  }

  /**
   * Records one message's route and why (a log line and the recent list), also for a message the chat did not let
   * the gate look at (a code chat, a guest, a picture).
   *
   * @param route - Where it went.
   * @param chars - The message's length (never its text).
   * @param reason - Why it was not the small model's own route, when it was not.
   * @param ms - How long the sort took.
   */
  note(route: GateRoute, chars: number, reason?: string, ms = 0): void {
    this.recentList.push({ at: new Date().toISOString(), route, ...(reason ? { reason } : {}), ms, chars });
    if (this.recentList.length > RECENT_DECISIONS) this.recentList.shift();
    this.deps.log?.(`gate: ${route}${reason ? ` (${reason})` : ""} in ${ms} ms, ${chars} chars`);
  }

  /** @returns The last {@link RECENT_DECISIONS} decisions, oldest first (copies). */
  recent(): GateRecord[] {
    return this.recentList.map((r) => ({ ...r }));
  }

  /**
   * The gate model's JSON call for a tool the gate itself runs (the link reader), unless the gate may not run now.
   *
   * @param force - The chat is in gate mode.
   * @returns The call, or undefined (no model, or the full game mode).
   */
  askModel(force = false): AskJson | undefined {
    return this.deps.paused() ? undefined : this.deps.ask(force);
  }

  /**
   * Loads the gate's model in the background while the gate is on.
   *
   * @param force - The chat is in gate mode.
   * @param needed - A message needs it now; without, a warm-up (start, turned on) that "Keep models loaded" off skips.
   */
  warm(force = false, needed = false): void {
    if (!this.on(force) || !this.deps.warm) return;
    void this.deps.warm(needed).then(
      (done) => void (done !== false && this.deps.log?.("gate: its model is loaded")),
      (e: unknown) => this.deps.log?.(`gate: its model did not load: ${e instanceof Error ? e.message : String(e)}`),
    );
  }

  /**
   * The gate's own turn for a quick message: its model with only the light tools the chat has.
   *
   * @param chatTools - The chat's tool names.
   * @param force - The chat is in gate mode.
   * @returns The turn, or undefined when it has no model now.
   */
  quickTurn(chatTools: Iterable<string>, force = false): GateTurn | undefined {
    const ask = this.deps.ask(force);
    if (!ask || this.deps.paused()) return undefined;
    const turn = gateModelTurn(ask);
    // How its answer went goes on this message's record, made by decide() just before (a failure hands the message to
    // the big model without a word in the chat).
    const last = this.recentList.at(-1);
    const model: ModelTurn = async (request, signal, onText) => {
      try {
        const r = await turn(request, signal, onText);
        if (last) last.answer = r.toolCalls.length ? "tool" : r.text.trim() ? "answered" : "handed over";
        if (!r.toolCalls.length && !r.text.trim()) this.deps.log?.("gate: the quick answer was empty; the big model answers");
        return r;
      } catch (e) {
        if (last) last.answer = "failed";
        this.deps.log?.(`gate: the quick answer failed (${e instanceof Error ? e.message : String(e)}); the big model answers`);
        throw e;
      }
    };
    return { modelId: this.deps.modelId(), model, tools: lightTools(chatTools) };
  }

  /**
   * The live translator for an answer to this message, when `gate.translate` is on and the user wrote Hebrew.
   *
   * @param userText - The user's message.
   * @param force - The chat is in gate mode (`gate.translate` still decides about translating).
   * @returns The sentence translator, or undefined.
   */
  translatorFor(userText: string, force = false): ((sentence: string, signal: AbortSignal) => Promise<string>) | undefined {
    const s = this.deps.settings();
    return (s.on || force) && s.translate && this.deps.translate && hasHebrew(userText) ? (sentence, signal) => this.deps.translate!(sentence, signal) : undefined;
  }

  /**
   * The input translator for a message, when `gate.translate` is on and the user wrote Hebrew: the gate's model puts
   * it into English for the big model (translate-in.ts; code, paths and names kept as written).
   *
   * @param userText - The user's message.
   * @param force - The chat is in gate mode.
   * @returns The translator (undefined English: send the message as written), or undefined.
   */
  inputTranslatorFor(userText: string, force = false): ((signal: AbortSignal) => Promise<string | undefined>) | undefined {
    const s = this.deps.settings();
    const ask = this.deps.ask(force);
    if (!(s.on || force) || !s.translate || !ask || this.deps.paused() || !hasHebrew(userText)) return undefined;
    return (signal) => translateInput(ask, userText, signal);
  }

  /**
   * Plans a multi-model job and starts it: the planner writes the plan, the runner goes step by step in the
   * background, and the returned turn is the chat's answer now (the plan in a few lines, marked as the gate's).
   *
   * @param text - The user's message.
   * @param chat - The chat's models, how to load one and run a step, and its event channel.
   * @param signal - The user's Stop (while planning).
   * @param force - The chat is in gate mode.
   * @returns The gate turn with the plan's summary, or undefined when no valid plan came (the big model answers).
   */
  async plan(text: string, chat: PlanChat, signal?: AbortSignal, force = false): Promise<GateTurn | undefined> {
    const ask = this.deps.ask(force);
    if (!ask || this.deps.paused()) return undefined;
    const models = await chat.manifest().catch(() => []);
    const check = await askPlan(ask, text, models, signal);
    if (!check.ok) {
      this.deps.log?.(`gate: no plan (${check.error})`);
      return undefined;
    }
    const planId = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    this.launch(planId, check.plan, chat, models);
    const summary = planSummary(check.plan, hasHebrew(text));
    const turn: ModelTurn = async (_req, _signal, onText) => {
      onText(summary);
      return { text: summary, toolCalls: [] };
    };
    return { modelId: this.deps.modelId(), model: turn, tools: [] };
  }

  /**
   * Makes the runner of a plan and starts it a moment later (after this turn's answer is posted); the chat stays free.
   *
   * @param planId - The plan's id.
   * @param plan - A checked plan.
   * @param chat - The chat's models, loading, steps and event channel.
   * @param models - The chat's models as the plan was made (steps keep their state, e.g. loaded).
   * @param resume - A saved plan going on from its scheduled step (it does not say "started" again).
   */
  private launch(planId: string, plan: GatePlan, chat: PlanChat, models: ManifestEntry[], resume?: PlanSnapshot): void {
    const { unloadMedia, unloadMain, ...pc } = this.deps.pc;
    const runner = new PlanRunner(plan, {
      ...pc,
      model: (name) => models.find((m) => m.name === name),
      load: (entry, sig) => (entry.path ? chat.loadModel(entry, sig) : Promise.resolve()),
      // Media engines go right after their step; the chat model only after a failure (to free memory for the retry).
      unload: (entry) => (MEDIA_KINDS.has(entry.kind) ? unloadMedia() : unloadMain()),
      run: (step, inputs, sig) => chat.runStep(step, inputs, sig),
      // Each change of the card may change what is waiting for its time: keep the file in step.
      emit: (update, line) => (chat.emit(planId, update, line), this.save()),
      models: () => models,
      // In the chat a busy PC waits for the user's choice (smaller model / wait / schedule) instead of starting alone.
      holdWhenBusy: true,
      startDelayMs: this.deps.planStartDelayMs ?? PLAN_START_DELAY_MS,
    });
    if (resume) runner.restore(resume);
    this.plans.set(planId, { chatId: chat.chatId, runner });
    setTimeout(() => {
      void runner.start().catch((e: Error) => this.deps.log?.(`gate: plan ${planId} failed: ${e.message}`)).finally(() => (this.plans.delete(planId), this.save()));
    }, 0);
  }

  /**
   * Puts back the plan steps that were scheduled for later when KesherAI closed: each goes on waiting for its time in
   * its chat and shows in the Scheduled list again. A plan whose chat is gone is dropped.
   *
   * @param chatFor - A chat's models and tools by id, or undefined when that chat no longer exists.
   * @returns How many plans were restored.
   */
  async restore(chatFor: (chatId: string) => PlanChat | undefined): Promise<number> {
    let n = 0;
    for (const saved of (this.deps.store?.load() ?? []).map(checkStored)) {
      const chat = saved && !this.plans.has(saved.planId) ? chatFor(saved.chatId) : undefined;
      if (!saved || !chat) continue;
      this.launch(saved.planId, saved.plan, chat, await chat.manifest().catch(() => []), saved.snapshot);
      n++;
    }
    this.save();
    return n;
  }

  /** Writes every plan that has a step waiting for its time (and so removes the ones that no longer do). */
  private save(): void {
    if (!this.deps.store) return;
    const items: StoredPlan[] = [];
    for (const [planId, p] of this.plans) {
      const snapshot = p.runner.snapshot();
      if (snapshot) items.push({ planId, chatId: p.chatId, plan: p.runner.plan, snapshot });
    }
    this.deps.store.save(items);
  }

  /**
   * Cancels a running plan of a chat.
   *
   * @returns Whether there was one.
   */
  cancel(chatId: string, planId: string): boolean {
    const p = this.plans.get(planId);
    if (!p || p.chatId !== chatId) return false;
    p.runner.cancel();
    return true;
  }

  /**
   * Skips one step of a running plan of a chat.
   *
   * @returns Whether the step could still be skipped.
   */
  skip(chatId: string, planId: string, stepId: string): boolean {
    const p = this.plans.get(planId);
    return !!p && p.chatId === chatId && p.runner.skip(stepId);
  }

  /** A running plan of a chat, or undefined. */
  private runner(chatId: string, planId: string): PlanRunner | undefined {
    const p = this.plans.get(planId);
    return p && p.chatId === chatId ? p.runner : undefined;
  }

  /**
   * Changes the order of a plan's steps before it starts.
   *
   * @returns Done, or why not (the plan started, a step would come before one it uses, no such plan).
   */
  reorder(chatId: string, planId: string, order: readonly string[]): GateActionResult {
    return this.runner(chatId, planId)?.reorder(order) ?? { ok: false, error: NO_PLAN };
  }

  /**
   * "Smaller model" for a plan's waiting step.
   *
   * @returns The model, or why not.
   */
  smaller(chatId: string, planId: string): GateActionResult {
    return this.runner(chatId, planId)?.useSmaller() ?? { ok: false, error: NO_PLAN };
  }

  /**
   * "Wait until free" for a plan's waiting step.
   *
   * @returns Whether a step was waiting.
   */
  waitFree(chatId: string, planId: string): boolean {
    return !!this.runner(chatId, planId)?.waitUntilFree();
  }

  /**
   * "Schedule" (or change the time of) a plan's waiting step.
   *
   * @param when - A time (ms since 1970) or `free` (when the game / heavy app closes).
   * @returns Whether a step was waiting.
   */
  schedule(chatId: string, planId: string, when: number | "free"): boolean {
    const ok = !!this.runner(chatId, planId)?.schedule(when);
    if (ok) this.save();
    return ok;
  }

  /**
   * Cancels a scheduled step (the plan is on hold again, waiting for a choice).
   *
   * @param planId - The plan (the scheduled item's id).
   * @returns Whether it was scheduled.
   */
  unschedule(planId: string): boolean {
    const ok = !!this.plans.get(planId)?.runner.unschedule();
    if (ok) this.save();
    return ok;
  }

  /**
   * Reschedules a scheduled step from the Scheduled list (which does not know the chat).
   *
   * @returns Whether it was scheduled.
   */
  reschedule(planId: string, when: number | "free"): boolean {
    const p = this.plans.get(planId);
    const ok = !!p && p.runner.wait()?.choices.mode === "scheduled" && p.runner.schedule(when);
    if (ok) this.save();
    return ok;
  }

  /** @returns Every scheduled plan step, for the unified Scheduled list. */
  scheduled(): GateScheduled[] {
    const out: GateScheduled[] = [];
    for (const [planId, p] of this.plans) {
      // The snapshot, not the wait: a restored plan is listed before its first check of the PC.
      const snap = p.runner.snapshot();
      const step = snap && p.runner.plan.steps.find((x) => x.id === snap.stepId);
      if (!snap || !step) continue;
      out.push({ id: planId, chatId: p.chatId, stepId: step.id, title: step.input.slice(0, 120), kind: step.kind, ...(snap.at !== undefined ? { due: snap.at } : {}), afterFree: !!snap.afterFree });
    }
    return out;
  }

  /** @returns The running plans of a chat with each step's state. */
  running(chatId: string): Array<{ planId: string; states: Record<string, string> }> {
    return [...this.plans].filter(([, p]) => p.chatId === chatId).map(([planId, p]) => ({ planId, states: p.runner.states() }));
  }
}

/** The answer when a chat has no such running plan. */
const NO_PLAN: GateText = { he: "התוכנית הזאת כבר לא רצה", en: "That plan is no longer running" };

/**
 * The plan in a few lines, as the gate's answer in the chat.
 *
 * @param plan - The plan.
 * @param he - Hebrew.
 * @returns The text.
 */
export function planSummary(plan: GatePlan, he: boolean): string {
  const order = planOrder(plan.steps) ?? plan.steps;
  const total = order.reduce((s, x) => s + x.estSec, 0);
  const lines = order.map((s, i) => `${i + 1}. ${s.kind} — ${s.model} (${he ? "כ-" : "~"}${s.estSec} ${he ? "שנ׳" : "s"}): ${s.input.slice(0, 120)}`);
  const head = he ? `התוכנית (${order.length} שלבים, כ-${Math.ceil(total / 60)} דק׳), אחד אחרי השני:` : `The plan (${order.length} steps, about ${Math.ceil(total / 60)} min), one after another:`;
  const tail = he ? "כל תוצאה תופיע כאן כשהשלב שלה מסתיים. אפשר לשנות את הסדר לפני ההתחלה, לבטל או לדלג על שלב." : "Each result shows up here when its step ends. You can change the order before it starts, cancel or skip a step.";
  return `${head}\n${lines.join("\n")}\n\n${tail}`;
}
