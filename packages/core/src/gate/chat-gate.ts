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
import { classifyMessage, lightTools, type GateDecision } from "./classify.js";
import { gateModelTurn } from "./gate-turn.js";
import { MEDIA_KINDS, type ManifestEntry } from "./manifest.js";
import { askPlan, planOrder, type GatePlan } from "./plan.js";
import { PlanRunner, type PlanRunnerDeps } from "./plan-runner.js";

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
  /** The gate model's JSON call; undefined while it has no model (or the CPU pool is off). */
  ask(): AskJson | undefined;
  /** The gate model's id (for the usage records). */
  modelId(): string;
  /** True while the gate may not run (the full game mode, the processor at its limit). */
  paused(): boolean;
  /** The PC side of the plans. */
  pc: GatePc;
  /** Translates one sentence into Hebrew (the translator), when there is one. */
  translate?(sentence: string, signal: AbortSignal): Promise<string>;
  log?(line: string): void;
}

/** A running plan, by its id. */
interface Running {
  chatId: string;
  runner: PlanRunner;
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

  /** @param deps - See {@link ChatGateDeps}. */
  constructor(private readonly deps: ChatGateDeps) {}

  /** @returns Whether the gate is on (the setting) and has a model to ask. */
  on(): boolean {
    return this.deps.settings().on && !!this.deps.ask();
  }

  /**
   * Sorts one message: quick, big or plan (big on any doubt or failure).
   *
   * @param text - The user's message.
   * @param signal - The user's Stop.
   * @returns The decision.
   */
  async decide(text: string, signal?: AbortSignal): Promise<GateDecision> {
    const d = await classifyMessage(text, { ask: this.deps.ask(), paused: () => this.deps.paused() }, signal);
    this.deps.log?.(`gate: ${d.route}${d.fellBack ? ` (${d.fellBack})` : ""} in ${d.ms} ms`);
    return d;
  }

  /**
   * The gate's own turn for a quick message: its model with only the light tools the chat has.
   *
   * @param chatTools - The chat's tool names.
   * @returns The turn, or undefined when it has no model now.
   */
  quickTurn(chatTools: Iterable<string>): GateTurn | undefined {
    const ask = this.deps.ask();
    if (!ask || this.deps.paused()) return undefined;
    return { modelId: this.deps.modelId(), model: gateModelTurn(ask), tools: lightTools(chatTools) };
  }

  /**
   * The live translator for an answer to this message, when `gate.translate` is on and the user wrote Hebrew.
   *
   * @param userText - The user's message.
   * @returns The sentence translator, or undefined.
   */
  translatorFor(userText: string): ((sentence: string, signal: AbortSignal) => Promise<string>) | undefined {
    const s = this.deps.settings();
    return s.on && s.translate && this.deps.translate && hasHebrew(userText) ? (sentence, signal) => this.deps.translate!(sentence, signal) : undefined;
  }

  /**
   * Plans a multi-model job and starts it: the planner writes the plan, the runner goes step by step in the
   * background, and the returned turn is the chat's answer now (the plan in a few lines, marked as the gate's).
   *
   * @param text - The user's message.
   * @param chat - The chat's models, how to load one and run a step, and its event channel.
   * @param signal - The user's Stop (while planning).
   * @returns The gate turn with the plan's summary, or undefined when no valid plan came (the big model answers).
   */
  async plan(text: string, chat: PlanChat, signal?: AbortSignal): Promise<GateTurn | undefined> {
    const ask = this.deps.ask();
    if (!ask || this.deps.paused()) return undefined;
    const models = await chat.manifest().catch(() => []);
    const check = await askPlan(ask, text, models, signal);
    if (!check.ok) {
      this.deps.log?.(`gate: no plan (${check.error})`);
      return undefined;
    }
    const planId = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const { unloadMedia, unloadMain, ...pc } = this.deps.pc;
    const runner = new PlanRunner(check.plan, {
      ...pc,
      model: (name) => models.find((m) => m.name === name),
      load: (entry, sig) => (entry.path ? chat.loadModel(entry, sig) : Promise.resolve()),
      // Media engines go right after their step; the chat model only after a failure (to free memory for the retry).
      unload: (entry) => (MEDIA_KINDS.has(entry.kind) ? unloadMedia() : unloadMain()),
      run: (step, inputs, sig) => chat.runStep(step, inputs, sig),
      emit: (update, line) => chat.emit(planId, update, line),
    });
    this.plans.set(planId, { chatId: chat.chatId, runner });
    // It runs after this turn's answer is posted; the chat stays free meanwhile.
    setTimeout(() => {
      void runner.start().catch((e: Error) => this.deps.log?.(`gate: plan ${planId} failed: ${e.message}`)).finally(() => this.plans.delete(planId));
    }, 0);
    const summary = planSummary(check.plan, hasHebrew(text));
    const turn: ModelTurn = async (_req, _signal, onText) => {
      onText(summary);
      return { text: summary, toolCalls: [] };
    };
    return { modelId: this.deps.modelId(), model: turn, tools: [] };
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

  /** @returns The running plans of a chat with each step's state. */
  running(chatId: string): Array<{ planId: string; states: Record<string, string> }> {
    return [...this.plans].filter(([, p]) => p.chatId === chatId).map(([planId, p]) => ({ planId, states: p.runner.states() }));
  }
}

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
  const tail = he ? "כל תוצאה תופיע כאן כשהשלב שלה מסתיים. אפשר לבטל או לדלג על שלב." : "Each result shows up here when its step ends. You can cancel or skip a step.";
  return `${head}\n${lines.join("\n")}\n\n${tail}`;
}
