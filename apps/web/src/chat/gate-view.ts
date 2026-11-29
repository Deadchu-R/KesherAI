import type { AgentEvent, GateBusyChoices, GatePlanStep, GateStepResult, GateText } from "@kesher/shared";

/*
 * The chat gate's cards (gate/chat-gate.ts, plan-runner.ts), folded from the chat's events: the instant "got it —
 * loading X" line (`gate_ack`, a later event with the same id replaces it), the multi-model plan card (`gate_plan`
 * events of one planId, drawn where the plan began) and which messages the chat hides ("answer with the big model":
 * the re-sent question, and the quick answer once the big one lands). Pure, so it is tested without a browser.
 */

type Ev<T extends AgentEvent["type"]> = Extract<AgentEvent, { type: T }>;

/** Where one plan step stands on the card. */
export type GateStepState = "waiting" | "loading" | "running" | "done" | "failed" | "skipped" | "paused";

/** One step as the plan card draws it. */
export interface GateStepView {
  step: GatePlanStep;
  state: GateStepState;
  /** While loading: the model's measured load time (s) and when the load began (ms since 1970, from the event). */
  loadSec?: number;
  loadingSince?: number;
  /** While running: its place in the plan (n of N). */
  n?: number;
  total?: number;
  result?: GateStepResult;
  /** The last failure (with `willRetry`, the step is tried once more). */
  error?: string;
  willRetry?: boolean;
  /** Why it was skipped: the user's Skip, or a step it needs did not finish. */
  why?: "user" | "dependency";
}

/** A plan card's whole state. */
export interface GatePlanView {
  planId: string;
  /** The seq of the plan's first event: the card is drawn there. */
  firstSeq: number;
  /** The newest plain line (shown under the title). */
  line: GateText;
  steps: GateStepView[];
  status: "running" | "paused" | "done" | "stopped" | "cancelled";
  /** While paused: why (the guard found too little room, a game runs…). */
  paused?: GateText;
  /** While paused: the busy-PC choices (smaller model / wait / schedule) and the one in force. */
  choices?: GateBusyChoices;
  /** The chat model the plan unloaded, being loaded again after it. */
  reload?: { model: string; state: "loading" | "ready" | "failed"; loadSec?: number; since: number };
}

/** The newest state of one ack line, drawn where its first event was. */
export interface GateAckView {
  ev: Ev<"gate_ack">;
  firstSeq: number;
}

const atMs = (e: AgentEvent): number => Date.parse(e.at) || 0;

/** A paused plan goes on (a step loads or runs again). */
function resume(v: GatePlanView): void {
  if (v.status !== "paused") return;
  v.status = "running";
  delete v.paused;
  delete v.choices;
}

/**
 * Folds one plan update into its card state. Updates for unknown steps are ignored (a plan always starts with its
 * steps); a step that is done or skipped stays so.
 *
 * @param v - The card so far (changed in place).
 * @param e - The plan event.
 */
function applyPlan(v: GatePlanView, e: Ev<"gate_plan">): void {
  v.line = e.line;
  const step = (id: string) => v.steps.find((s) => s.step.id === id);
  switch (e.phase) {
    case "start":
      v.steps = e.steps.map((s) => ({ step: s, state: "waiting" }));
      return;
    case "loading": {
      const s = step(e.stepId);
      if (!s) return;
      s.state = "loading";
      s.loadingSince = atMs(e);
      if (e.loadSec !== undefined) s.loadSec = e.loadSec;
      resume(v);
      return;
    }
    case "running": {
      const s = step(e.stepId);
      if (!s) return;
      Object.assign(s, { state: "running", n: e.step, total: e.total });
      resume(v);
      return;
    }
    case "stepDone": {
      const s = step(e.stepId);
      if (!s) return;
      s.state = "done";
      s.result = e.result;
      delete s.error;
      delete s.willRetry;
      return;
    }
    case "failed": {
      const s = step(e.stepId);
      if (!s) return;
      // A failure that will be retried keeps the step going (the note says so); otherwise it is failed for good.
      Object.assign(s, { state: e.willRetry ? "loading" : "failed", error: e.error, willRetry: e.willRetry });
      return;
    }
    case "skipped": {
      const s = step(e.stepId);
      if (!s) return;
      s.state = "skipped";
      s.why = e.why;
      return;
    }
    case "paused": {
      const s = step(e.stepId);
      if (s && s.state !== "done") s.state = "paused";
      v.status = "paused";
      v.paused = e.reason;
      if (e.choices) v.choices = e.choices;
      else delete v.choices;
      return;
    }
    case "model": {
      const s = step(e.stepId);
      if (!s) return;
      s.step = { ...s.step, model: e.model, estSec: e.estSec };
      return;
    }
    case "reordered": {
      const at = new Map(e.order.map((id, i) => [id, i]));
      v.steps.sort((a, b) => (at.get(a.step.id) ?? 99) - (at.get(b.step.id) ?? 99));
      return;
    }
    case "reload":
      v.reload = { model: e.model, state: e.state, ...(e.loadSec !== undefined ? { loadSec: e.loadSec } : {}), since: v.reload?.state === "loading" && e.state !== "loading" ? v.reload.since : atMs(e) };
      return;
    case "done":
      v.status = e.status;
      delete v.paused;
      delete v.choices;
      for (const s of v.steps) {
        const r = e.results[s.step.id];
        if (r && s.state !== "done") {
          s.state = "done";
          s.result = r;
        } else if (!r && s.state !== "done" && s.state !== "failed" && s.state !== "skipped") s.state = "skipped"; // still open when the plan ended: it did not run
      }
      return;
  }
}

/**
 * The chat's plan cards from its events, in the order the plans began.
 *
 * @param events - The chat's events.
 * @returns Each plan's card state by planId.
 */
export function foldPlans(events: readonly AgentEvent[]): Map<string, GatePlanView> {
  const plans = new Map<string, GatePlanView>();
  for (const e of events) {
    if (e.type !== "gate_plan") continue;
    let v = plans.get(e.planId);
    if (!v) plans.set(e.planId, (v = { planId: e.planId, firstSeq: e.seq, line: e.line, steps: [], status: "running" }));
    applyPlan(v, e);
  }
  return plans;
}

/**
 * The chat's ack lines: the newest event of each id, drawn where its first one was.
 *
 * @param events - The chat's events.
 * @returns Each ack by id.
 */
export function foldAcks(events: readonly AgentEvent[]): Map<string, GateAckView> {
  const acks = new Map<string, GateAckView>();
  for (const e of events) {
    if (e.type !== "gate_ack") continue;
    const had = acks.get(e.id);
    acks.set(e.id, { ev: e, firstSeq: had?.firstSeq ?? e.seq });
  }
  return acks;
}

/**
 * Whether an ack line still shows: it goes as soon as the answer starts (an answer after it, or one being written
 * now while it is the newest line).
 *
 * @param a - The ack.
 * @param events - The chat's events.
 * @param writing - True while an answer streams in.
 * @param newest - True when this is the chat's newest ack.
 */
export function ackShows(a: GateAckView, events: readonly AgentEvent[], writing: boolean, newest: boolean): boolean {
  if (writing && newest) return false;
  return !events.some((e) => e.seq > a.firstSeq && e.type === "assistant");
}

/**
 * The events the chat does not draw as they are: every gate event but the one where its line or card sits, the
 * question re-sent by "answer with the big model" (`bigFor`, it shows above already), and a quick answer once the big
 * answer for it has landed (the big one takes its place).
 *
 * @param events - The chat's events.
 * @returns The seqs to skip.
 */
export function gateHidden(events: readonly AgentEvent[]): Set<number> {
  const hide = new Set<number>();
  const first = new Map<string, number>();
  for (const e of events) {
    // The gate's English for a message is shown inside that message's bubble (gateInputs), not on its own.
    if (e.type === "gate_input") {
      hide.add(e.seq);
      continue;
    }
    if (e.type !== "gate_ack" && e.type !== "gate_plan") continue;
    const key = e.type === "gate_ack" ? `a:${e.id}` : `p:${e.planId}`;
    if (first.has(key)) hide.add(e.seq);
    else first.set(key, e.seq);
  }
  events.forEach((e, i) => {
    if (e.type !== "user" || e.bigFor === undefined) return;
    hide.add(e.seq);
    const big = events.slice(i + 1).find((x) => x.type === "assistant" || x.type === "user");
    if (big?.type === "assistant" && big.by !== "gate") hide.add(e.bigFor);
  });
  return hide;
}

/**
 * What the big model got for each translated user message (`gate_input` follows its message): the user's bubble keeps
 * their own words with a "what the model got" toggle.
 *
 * @param events - The chat's events.
 * @returns The English by the user message's seq.
 */
export function gateInputs(events: readonly AgentEvent[]): Map<number, string> {
  const out = new Map<number, string>();
  let user: number | undefined;
  for (const e of events) {
    if (e.type === "user") user = e.seq;
    else if (e.type === "gate_input" && user !== undefined) out.set(user, e.text);
  }
  return out;
}

/**
 * Whether the steps can still be reordered: the plan is live and no step has begun (the server says the last word).
 *
 * @param v - The plan.
 */
export function canReorder(v: GatePlanView): boolean {
  return (v.status === "running" || v.status === "paused") && v.steps.length > 1 && v.steps.every((s) => s.state === "waiting" || s.state === "paused" || s.state === "skipped");
}

/**
 * The step ids after moving one step (drag, or up/down by one).
 *
 * @param ids - The order now.
 * @param from - The moved step's index.
 * @param to - Its new index (clamped).
 * @returns The new order (the same array content when nothing moves).
 */
export function moveStep(ids: readonly string[], from: number, to: number): string[] {
  const out = [...ids];
  const t = Math.max(0, Math.min(out.length - 1, to));
  if (from < 0 || from >= out.length || t === from) return out;
  const [x] = out.splice(from, 1);
  out.splice(t, 0, x!);
  return out;
}

/**
 * Whether an order puts a step before a step it uses (checked on the card before asking the server, so the drag
 * snaps back at once with the reason).
 *
 * @param steps - The plan's steps.
 * @param order - The new order.
 * @returns The step and the one it needs, or undefined when the order is fine.
 */
export function orderProblem(steps: readonly GatePlanStep[], order: readonly string[]): { step: GatePlanStep; needs: GatePlanStep } | undefined {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const seen = new Set<string>();
  for (const id of order) {
    const s = byId.get(id);
    if (!s) continue;
    const missing = s.dependsOn.find((d) => !seen.has(d));
    if (missing && byId.has(missing)) return { step: s, needs: byId.get(missing)! };
    seen.add(id);
  }
  return undefined;
}

/**
 * The default time offered by "Schedule" when there is no "after the game" option to pick: the next full hour at least
 * 30 minutes away.
 *
 * @param now - The time now (ms).
 * @returns A time (ms).
 */
export function suggestScheduleAt(now: number): number {
  const d = new Date(now + 30 * 60_000);
  d.setMinutes(0, 0, 0);
  return d.getTime() + 3_600_000;
}

/**
 * The gate answers that "answer with the big model" was already pressed for (the button goes, the line says the big
 * model is answering until its answer replaces this one).
 *
 * @param events - The chat's events.
 * @returns The seqs of those quick answers.
 */
export function bigAsked(events: readonly AgentEvent[]): Set<number> {
  return new Set(events.flatMap((e) => (e.type === "user" && e.bigFor !== undefined ? [e.bigFor] : [])));
}

/**
 * How far a model load has come, for the thin bar: the seconds since it began over its measured load time.
 *
 * @param elapsedSec - Seconds since the load began.
 * @param loadSec - The measured load time (unknown → no bar).
 * @returns 0–1, or undefined without a load time; never 1 before it is done (it stops at 95%).
 */
export function loadFraction(elapsedSec: number, loadSec: number | undefined): number | undefined {
  if (!loadSec || loadSec <= 0) return undefined;
  return Math.min(0.95, Math.max(0, elapsedSec / loadSec));
}

/**
 * The plan's one-line summary once it ended: how many steps finished and how long it took.
 *
 * @param v - The plan.
 * @returns Done, failed and skipped counts.
 */
export function planCounts(v: GatePlanView): { done: number; failed: number; skipped: number; total: number } {
  const n = (s: GateStepState) => v.steps.filter((x) => x.state === s).length;
  return { done: n("done"), failed: n("failed"), skipped: n("skipped"), total: v.steps.length };
}

/**
 * The step the GPU line is about: the one loading or running now.
 *
 * @param v - The plan.
 * @returns That step, or undefined.
 */
export function activeStep(v: GatePlanView): GateStepView | undefined {
  return v.steps.find((s) => s.state === "loading" || s.state === "running");
}

/** One translated part of an answer (a paragraph) with the model's own words for it. */
export interface TranslatedPart {
  text: string;
  original: string;
}

const PARAGRAPH = /\n[ \t]*\n/;

/**
 * Pairs a translated answer with the model's own words, paragraph by paragraph (Roee 29.11: each translated part has
 * its own "show original" toggle). The live translator keeps each sentence's spacing (sentence-stream.ts), so the
 * paragraphs line up; when they do not, the whole answer is one part, so no part ever shows another one's original.
 * While the answer streams the original runs ahead: only the paragraphs translated so far are paired.
 *
 * @param text - The translated text (whole, or as far as it came).
 * @param original - The model's own words.
 * @param streaming - True while both still grow.
 * @returns The parts, in order (none for an empty text).
 */
export function translatedParts(text: string, original: string, streaming = false): TranslatedPart[] {
  const t = text.trim().split(PARAGRAPH).filter((p) => p.trim());
  const o = original.trim().split(PARAGRAPH).filter((p) => p.trim());
  if (!t.length) return [];
  const lined = streaming ? o.length >= t.length : o.length === t.length;
  if (!lined) return [{ text: text.trim(), original: original.trim() }];
  return t.map((p, i) => ({ text: p.trim(), original: o[i]!.trim() }));
}

/** A model file the gate may use: a file name in the models folder (the server's own check, config.ts `gate.model`). */
const FILE = /^[\w.+-]{1,200}$/;
/** Bigger files are not "fast" on a processor; the list leaves them out. */
const MAX_BYTES = 8 * 1024 ** 3;

/**
 * Settings › Fast CPU model: picks the small GGUF files the gate can run on the processor from the local model list, smallest first.
 *
 * @param rows - GET /api/models/local.
 * @returns File names (the last part of the path) with their size in GB.
 */
export function gateModelChoices(rows: Array<{ name: string; size: number; gguf?: boolean }>): Array<{ file: string; gb: number }> {
  const seen = new Set<string>();
  return rows
    .filter((r) => r.gguf && r.size > 0 && r.size <= MAX_BYTES)
    .map((r) => ({ file: r.name.split(/[\\/]/).pop() ?? "", gb: Math.round((r.size / 1024 ** 3) * 10) / 10 }))
    .filter((r) => {
      // Vision projector files are not chat models; the same file in two folders shows once.
      if (!FILE.test(r.file) || /mmproj/i.test(r.file) || seen.has(r.file)) return false;
      seen.add(r.file);
      return true;
    })
    .sort((a, b) => a.gb - b.gb);
}

/**
 * A server error in both languages: the gate's routes send `he` beside `error`, so the card speaks the user's language.
 *
 * @param e - The thrown error (api.ts ApiError keeps the answer's body).
 * @returns The message in both languages (English for both when the server sent no Hebrew).
 */
export function bilingualError(e: unknown): GateText {
  const en = e instanceof Error ? e.message : String(e);
  const he = (e as { body?: { he?: unknown } } | undefined)?.body?.he;
  return { he: typeof he === "string" && he ? he : en, en };
}
