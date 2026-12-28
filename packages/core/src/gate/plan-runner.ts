/**
 * Runs a gate plan (WORK_LIST "planner" + "keep/unload rule"; research r-20261129-21 task 3): the steps go one at a
 * time through the heavy-job gate (heavy-gate.ts), in dependency order: check the PC → check the graphics memory →
 * load the step's model → run the step through the chat's existing tool for its kind → unload a media model right
 * after its step (the main chat model keeps its own idle time, it is likely needed again).
 *
 * - A failed step: its model is unloaded (memory freed), the step is tried once more, then the plan stops; the
 *   finished steps' results are kept and reported.
 * - Cancel stops the whole plan; skip drops one step (a running one is aborted); steps that needed a skipped or
 *   failed step are skipped too.
 * - A busy PC (a game, a heavy app, the card too hot, not enough graphics memory even after unloading KesherAI's own
 *   models): the plan pauses with the reason and the three choices (Roee 29.11 14:09): a smaller model of the same
 *   kind that fits ({@link PlanRunner.useSmaller}), wait until the PC is free and start by itself
 *   ({@link PlanRunner.waitUntilFree}), or a scheduled time ({@link PlanRunner.schedule}). With `holdWhenBusy` (the
 *   chat) nothing starts by itself until one is chosen; without it the plan waits and checks again.
 * - Before the first step starts the user may change the order ({@link PlanRunner.reorder}); an order that puts a step
 *   before a step it uses is refused.
 * - One GPU model at a time: when a step's model fits only after unloading KesherAI's own models (the chat model),
 *   they are unloaded first, and the chat model is loaded again when the plan ends (a `reload` line on the card).
 */
import type { GateBusyChoices, GatePlanStep, GatePlanUpdate, GateStepResult, GateText } from "@kesher/shared";
import type { HeavyLabel } from "../heavy-gate.js";
import { MEDIA_KINDS, pickSmaller, preflight, type ManifestEntry } from "./manifest.js";
import { checkOrder, planOrder, type GatePlan } from "./plan.js";

/** Why the PC cannot take a heavy step; `soft` when it is a game or heavy app (a smaller model that fits may still go). */
export type GateBusy = GateText & { soft?: boolean };

/** A user action's answer: done, or why not (both languages, for the card's message). */
export type GateActionResult = { ok: true; model?: string } | { ok: false; error: GateText };

/** How often a paused plan checks the PC again (ms). */
export const BUSY_RECHECK_MS = 15_000;

/** What the runner needs. */
export interface PlanRunnerDeps {
  /** The heavy-job gate (one heavy job at a time). */
  gate: { run<T>(label: HeavyLabel, job: () => Promise<T>, signal?: AbortSignal): Promise<T> };
  /** The manifest entry of a step's model. */
  model(name: string): ManifestEntry | undefined;
  /** Loads a model (a chat/code file becomes the main model; a media model is loaded by its tool, so this may do nothing). */
  load(entry: ManifestEntry, signal: AbortSignal): Promise<void>;
  /** Unloads a model (frees its memory). */
  unload(entry: ManifestEntry): Promise<void>;
  /** Runs one step with the results of the steps it depends on. */
  run(step: GatePlanStep, inputs: Record<string, GateStepResult>, signal: AbortSignal): Promise<GateStepResult>;
  /** Why the PC cannot take a heavy step now (a game, a heavy app, a hot card), or undefined when it can. */
  busy(): Promise<GateBusy | undefined>;
  /** Free graphics memory now (MB); undefined when unknown (the load is let through). */
  freeVramMb(): Promise<number | undefined>;
  /** Graphics memory KesherAI's own loaded models take and may unload (MB). */
  ownVramMb?(): Promise<number>;
  /** Unloads KesherAI's own models to make room (the main chat model too, when needed). */
  freeOwn?(): Promise<void>;
  /** Gets every change, with the plain line to show. */
  emit(update: GatePlanUpdate, text: GateText): void;
  /**
   * The busy hook: what to do while the PC is busy (the later choices: a smaller model, wait, schedule). `wait` checks
   * again after {@link BUSY_RECHECK_MS}; `stop` ends the plan with the finished steps kept. Default: wait.
   */
  onBusy?(step: GatePlanStep, reason: GateText): Promise<"wait" | "stop">;
  /** Waits (tests pass a fast one). */
  sleep?(ms: number, signal: AbortSignal): Promise<void>;
  /** The whole manifest (for the "smaller model" choice and the chat model to load again after the plan). */
  models?(): readonly ManifestEntry[];
  /** On a busy PC nothing starts by itself until the user picks a choice (the chat's plans); default: wait and go on. */
  holdWhenBusy?: boolean;
  /** A short time before the first step, so the order can still be changed on the card (ms; default 0). */
  startDelayMs?: number;
  /** The time now (tests pass a fake clock). */
  now?(): number;
}

/** The busy choice in force for the step that waits (`auto`: the runner's default without `holdWhenBusy`). */
interface BusyMode {
  stepId: string;
  kind: "auto" | "hold" | "wait" | "scheduled";
  at?: number;
  afterFree?: boolean;
  since: number;
}

/**
 * What a plan keeps while one step waits for a scheduled time, so it can go on after KesherAI restarts
 * (gate-store.ts): the steps' states, the finished results and the waiting step with its time.
 */
export interface PlanSnapshot {
  states: Record<string, StepState>;
  results: Record<string, GateStepResult>;
  /** The waiting step. */
  stepId: string;
  /** When it starts (ms since 1970); none with `afterFree`. */
  at?: number;
  /** Starts when the game / heavy app closes. */
  afterFree?: boolean;
}

/** What the runner says while a step waits for room: the step and the choices shown on the card. */
export interface PlanWait {
  stepId: string;
  reason: GateText;
  choices: GateBusyChoices;
}

/** One step's state in a plan. */
export type StepState = "pending" | "running" | "done" | "failed" | "skipped";

/** A pause that ends early when the signal aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Runs one plan; see the file's comment. */
export class PlanRunner {
  private readonly state = new Map<string, StepState>();
  private readonly results: Record<string, GateStepResult> = {};
  private readonly whole = new AbortController();
  private readonly stepCtl = new Map<string, AbortController>();
  private finished?: Promise<"done" | "stopped" | "cancelled">;
  /** True once a step got its room (loading or running): the order is fixed from then on. */
  private begun = false;
  /** Grows with each reorder, so a step waiting for room gives its place to the new first step. */
  private orderRev = 0;
  /** Steps the user moved to a smaller model (such a step may run beside a game when it fits). */
  private readonly smallerFor = new Set<string>();
  private mode?: BusyMode;
  private waiting?: PlanWait;
  /** Ends the current pause early (a choice was made, the order changed). */
  private wake?: () => void;
  /** The chat model unloaded to make room for a step, loaded again when the plan ends. */
  private freedMain?: ManifestEntry;
  /** Set by {@link restore}: the plan goes on from a scheduled step instead of starting. */
  private resumed = false;

  /**
   * @param plan - A checked plan (plan.ts validatePlan).
   * @param deps - See {@link PlanRunnerDeps}.
   */
  constructor(
    readonly plan: GatePlan,
    private readonly deps: PlanRunnerDeps,
  ) {
    for (const s of plan.steps) this.state.set(s.id, "pending");
  }

  /**
   * @returns What to keep so the plan can go on after a restart: only while a step waits for a scheduled time
   *   (otherwise there is nothing to resume; the plan's other waits and runs end with the app).
   */
  snapshot(): PlanSnapshot | undefined {
    const m = this.mode;
    if (m?.kind !== "scheduled" || (m.at === undefined && !m.afterFree)) return undefined;
    return { states: this.states(), results: { ...this.results }, stepId: m.stepId, ...(m.at !== undefined ? { at: m.at } : {}), ...(m.afterFree ? { afterFree: true } : {}) };
  }

  /**
   * Puts a saved plan back before {@link start}: finished steps stay finished (their results are the next steps'
   * inputs) and the waiting step is scheduled again as it was. The card's "plan started" line is not said twice.
   *
   * @param snap - From {@link snapshot}.
   */
  restore(snap: PlanSnapshot): void {
    for (const st of this.plan.steps) {
      const was = snap.states[st.id];
      // A step that was running when the app closed runs again.
      this.state.set(st.id, was === "done" || was === "failed" || was === "skipped" ? was : "pending");
    }
    Object.assign(this.results, snap.results);
    this.begun = [...this.state.values()].some((x) => x !== "pending");
    this.mode = { stepId: snap.stepId, kind: "scheduled", since: this.now(), ...(snap.at !== undefined ? { at: snap.at } : {}), ...(snap.afterFree ? { afterFree: true } : {}) };
    this.resumed = true;
  }

  /** @returns Each step's state now. */
  states(): Record<string, StepState> {
    return Object.fromEntries(this.state);
  }

  /**
   * Starts the plan (once; later calls get the same promise).
   *
   * @returns How it ended.
   */
  start(): Promise<"done" | "stopped" | "cancelled"> {
    this.finished ??= this.go();
    return this.finished;
  }

  /** Cancels the whole plan (the running step is aborted; finished results are kept). */
  cancel(): void {
    this.whole.abort();
  }

  /**
   * Skips one step: a waiting one is dropped, a running one is aborted.
   *
   * @param stepId - The step.
   * @returns Whether it could still be skipped.
   */
  skip(stepId: string): boolean {
    const st = this.state.get(stepId);
    if (st !== "pending" && st !== "running") return false;
    this.state.set(stepId, "skipped");
    this.stepCtl.get(stepId)?.abort();
    return true;
  }

  /** @returns Whether the plan has begun (a step got its room); the order is fixed from then on. */
  started(): boolean {
    return this.begun;
  }

  /** @returns The step waiting for room with its reason and choices, or undefined. */
  wait(): PlanWait | undefined {
    return this.waiting;
  }

  /**
   * Changes the order of the steps before the plan starts (the plan card's drag handles and up/down buttons).
   *
   * @param order - Every step id in the new order.
   * @returns Done, or why not: the plan already started, or a step would come before a step it uses.
   */
  reorder(order: readonly string[]): GateActionResult {
    if (this.begun || this.whole.signal.aborted) return { ok: false, error: line("התוכנית כבר התחילה; אי אפשר לשנות את הסדר", "The plan has already started; the order can no longer change") };
    const c = checkOrder(this.plan.steps, order);
    if (!c.ok) return c;
    this.plan.steps = c.steps;
    this.orderRev++;
    this.deps.emit({ phase: "reordered", order: c.steps.map((s) => s.id) }, line(`הסדר עודכן: ${c.steps.map((s) => s.kind).join(" ← ")}`, `New order: ${c.steps.map((s) => s.kind).join(" → ")}`));
    this.wake?.();
    return { ok: true };
  }

  /**
   * "Smaller model": the waiting step moves to the next smaller model of its kind that fits now.
   *
   * @returns The model's name, or why not.
   */
  useSmaller(): GateActionResult {
    const w = this.waiting;
    if (!w) return { ok: false, error: NOT_WAITING };
    if (!w.choices.smaller) return { ok: false, error: w.choices.smallerWhy ?? line("אין מודל קטן יותר", "No smaller model") };
    const step = this.plan.steps.find((s) => s.id === w.stepId);
    const from = step && this.deps.model(step.model);
    const to = this.deps.model(w.choices.smaller);
    if (!step || !from || !to) return { ok: false, error: NOT_WAITING };
    step.model = to.name;
    step.estSec = Math.max(1, step.estSec - from.loadSec + to.loadSec);
    this.smallerFor.add(step.id);
    // Picking it means "go with it": it starts as soon as it fits.
    if (this.mode) this.mode = { stepId: this.mode.stepId, kind: "wait", since: this.mode.since };
    this.deps.emit({ phase: "model", stepId: step.id, model: to.name, estSec: step.estSec }, line(`השלב ${step.kind} יעבור עם ${to.name} הקטן יותר`, `The ${step.kind} step will use the smaller ${to.name}`));
    this.wake?.();
    return { ok: true, model: to.name };
  }

  /**
   * "Wait until free": the waiting step starts by itself as soon as the PC is free (at once when it already is).
   *
   * @returns Whether a step was waiting.
   */
  waitUntilFree(): boolean {
    if (!this.waiting || !this.mode) return false;
    this.mode = { stepId: this.mode.stepId, kind: "wait", since: this.mode.since };
    this.showMode();
    return true;
  }

  /**
   * "Schedule": the waiting step starts at a time (or when the game / heavy app closes); if the PC is still busy then,
   * it starts as soon as it is free.
   *
   * @param when - A time (ms since 1970) or `free`.
   * @returns Whether a step was waiting.
   */
  schedule(when: number | "free"): boolean {
    if (!this.waiting || !this.mode) return false;
    this.mode = { stepId: this.mode.stepId, kind: "scheduled", since: this.mode.since, ...(when === "free" ? { afterFree: true } : { at: when }) };
    this.showMode();
    return true;
  }

  /**
   * Cancels a scheduled start: the step is on hold again, waiting for a choice.
   *
   * @returns Whether it was scheduled.
   */
  unschedule(): boolean {
    if (this.mode?.kind !== "scheduled") return false;
    this.mode = { stepId: this.mode.stepId, kind: "hold", since: this.mode.since };
    this.showMode();
    return true;
  }

  /** Puts the choice just made into the waiting state at once (the Scheduled list reads it) and wakes the wait. */
  private showMode(): void {
    const m = this.mode;
    if (m && this.waiting) {
      const { at: _at, afterFree: _af, ...rest } = this.waiting.choices;
      this.waiting = { ...this.waiting, choices: { ...rest, mode: m.kind === "auto" ? "wait" : m.kind, ...(m.at !== undefined ? { at: m.at } : {}), ...(m.afterFree ? { afterFree: true } : {}) } };
    }
    this.wake?.();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Waits `ms`, ending early on cancel or {@link wake}. */
  private async nap(ms: number): Promise<void> {
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    this.whole.signal.addEventListener("abort", stop, { once: true });
    this.wake = stop;
    try {
      await (this.deps.sleep ?? pause)(ms, ctl.signal);
    } finally {
      this.whole.signal.removeEventListener("abort", stop);
      if (this.wake === stop) this.wake = undefined;
    }
  }

  private async go(): Promise<"done" | "stopped" | "cancelled"> {
    const total = this.plan.steps.length;
    const first = planOrder(this.plan.steps) ?? [];
    if (!this.resumed) {
      this.deps.emit({ phase: "start", steps: this.plan.steps }, line(`תוכנית ב-${total} שלבים: ${first.map((s) => s.kind).join(" ← ")}`, `A plan in ${total} steps: ${first.map((s) => s.kind).join(" → ")}`));
      if (this.deps.startDelayMs) await this.nap(this.deps.startDelayMs);
    }
    let status: "done" | "stopped" | "cancelled" = "done";
    // The next step is picked again each time: the order may change while the first step waits for room.
    // A restored plan starts with its finished steps already visited.
    const visited = new Set<string>(this.resumed ? this.plan.steps.filter((x) => this.state.get(x.id) !== "pending").map((x) => x.id) : []);
    for (;;) {
      if (this.whole.signal.aborted) {
        status = "cancelled";
        break;
      }
      const step = (planOrder(this.plan.steps) ?? []).find((s) => !visited.has(s.id));
      if (!step) break;
      visited.add(step.id);
      if (this.state.get(step.id) === "skipped") {
        this.skippedByUser(step);
        continue;
      }
      if (step.dependsOn.some((d) => this.state.get(d) !== "done")) {
        this.state.set(step.id, "skipped");
        this.deps.emit({ phase: "skipped", stepId: step.id, why: "dependency" }, line(`דילגתי על ${step.kind}: שלב שהוא צריך לא הסתיים`, `Skipped ${step.kind}: a step it needs did not finish`));
        continue;
      }
      const ok = await this.runStep(step, visited.size, total);
      if (ok === "requeue") {
        visited.delete(step.id);
        continue;
      }
      if (ok === "cancelled") {
        status = "cancelled";
        break;
      }
      if (ok === "stopped") {
        status = "stopped";
        break;
      }
    }
    this.waiting = undefined;
    await this.reloadMain();
    const n = Object.keys(this.results).length;
    const text =
      status === "done"
        ? line(`התוכנית הסתיימה (${n}/${total} שלבים)`, `The plan is done (${n}/${total} steps)`)
        : status === "cancelled"
          ? line(`התוכנית בוטלה; ${n} שלבים שהסתיימו נשמרו`, `The plan was cancelled; ${n} finished steps are kept`)
          : line(`התוכנית נעצרה; ${n} שלבים שהסתיימו נשמרו`, `The plan stopped; ${n} finished steps are kept`);
    this.deps.emit({ phase: "done", status, results: { ...this.results } }, text);
    return status;
  }

  private skippedByUser(step: GatePlanStep): void {
    this.deps.emit({ phase: "skipped", stepId: step.id, why: "user" }, line(`דילגתי על ${step.kind}`, `Skipped ${step.kind}`));
  }

  /** Runs one step with its checks and its one retry. */
  private async runStep(step: GatePlanStep, n: number, total: number): Promise<"ok" | "next" | "stopped" | "cancelled" | "requeue"> {
    let entry: ManifestEntry | undefined;
    for (;;) {
      entry = this.deps.model(step.model);
      if (!entry) {
        this.state.set(step.id, "failed");
        this.deps.emit({ phase: "failed", stepId: step.id, error: `Unknown model ${step.model}`, willRetry: false }, line(`אין מודל ${step.model}`, `No model ${step.model}`));
        return "stopped";
      }
      const room = await this.waitForRoom(step, entry);
      if (room === "model") continue; // the user picked a smaller model: check again with it
      if (room === "next") this.skippedByUser(step);
      if (room !== "ok") return room;
      break;
    }
    // A chat/code step loads its own model as the chat's model: nothing to load back after the plan.
    if (entry.path && !MEDIA_KINDS.has(entry.kind)) this.freedMain = undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      // It may have been skipped while memory was freed, for its first run or for the retry.
      if (this.state.get(step.id) === "skipped") {
        this.skippedByUser(step);
        return "next";
      }
      const ctl = new AbortController();
      const onWhole = () => ctl.abort();
      this.whole.signal.addEventListener("abort", onWhole, { once: true });
      this.stepCtl.set(step.id, ctl);
      this.state.set(step.id, "running");
      try {
        const result = await this.deps.gate.run(
          { en: `Plan step: ${step.kind} (${entry.name})`, he: `שלב בתוכנית: ${step.kind} (${entry.name})` },
          async () => {
            ctl.signal.throwIfAborted();
            if (!entry.loaded) {
              this.deps.emit({ phase: "loading", stepId: step.id, model: entry.name, loadSec: entry.loadSec }, line(`טוען את ${entry.name} (כ-${entry.loadSec} שנ׳)`, `Loading ${entry.name} (~${entry.loadSec} s)`));
              await this.deps.load(entry, ctl.signal);
              entry.loaded = true;
            }
            this.deps.emit({ phase: "running", stepId: step.id, step: n, total }, line(`שלב ${n}/${total}: ${step.kind}`, `Step ${n}/${total}: ${step.kind}`));
            try {
              return await this.deps.run(step, this.inputsOf(step), ctl.signal);
            } finally {
              // A media model goes right after its step; the chat model keeps its idle time.
              if (MEDIA_KINDS.has(entry.kind)) {
                await this.deps.unload(entry).catch(() => undefined);
                entry.loaded = false;
              }
            }
          },
          ctl.signal,
        );
        ctl.signal.throwIfAborted();
        this.results[step.id] = result;
        this.state.set(step.id, "done");
        this.deps.emit({ phase: "stepDone", stepId: step.id, result }, line(`שלב ${n}/${total} הסתיים: ${step.kind}`, `Step ${n}/${total} done: ${step.kind}`));
        return "ok";
      } catch (e) {
        if (this.whole.signal.aborted) return "cancelled";
        if (this.state.get(step.id) === "skipped") {
          this.skippedByUser(step);
          return "next";
        }
        const error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
        const willRetry = attempt === 0;
        this.deps.emit({ phase: "failed", stepId: step.id, error, willRetry }, willRetry ? line(`שלב ${step.kind} נכשל; מפנה זיכרון ומנסה שוב`, `Step ${step.kind} failed; freeing memory and trying again`) : line(`שלב ${step.kind} נכשל שוב: ${error}`, `Step ${step.kind} failed again: ${error}`));
        // Free the memory before the retry (and after the last failure), whatever the kind.
        await this.deps.unload(entry).catch(() => undefined);
        entry.loaded = false;
      } finally {
        this.whole.signal.removeEventListener("abort", onWhole);
        this.stepCtl.delete(step.id);
      }
    }
    this.state.set(step.id, "failed");
    return "stopped";
  }

  /**
   * Waits until the PC can take the step and its model fits. While it waits the card gets the reason and the choices
   * (a change is said once). Returns `requeue` when the order changed (another step may now be first), `model` when
   * the user picked a smaller model, `next` when the step was skipped, `stopped` when the busy hook says so.
   */
  private async waitForRoom(step: GatePlanStep, entry: ManifestEntry): Promise<"ok" | "next" | "stopped" | "cancelled" | "requeue" | "model"> {
    const rev = this.orderRev;
    const model = step.model;
    if (this.mode?.stepId !== step.id) this.mode = undefined; // each step's wait starts without a choice
    let said = "";
    for (;;) {
      if (this.whole.signal.aborted) return "cancelled";
      if (this.orderRev !== rev) return "requeue";
      if (step.model !== model) return "model";
      let reason: GateBusy | undefined = await this.deps.busy().catch(() => undefined);
      // A smaller model the user picked may run beside a game or heavy app, as long as it fits the free memory.
      if (reason?.soft && this.smallerFor.has(step.id)) reason = undefined;
      let free: number | undefined;
      let own = 0;
      let unloadFirst = false;
      if (!reason && !entry.loaded) {
        free = await this.deps.freeVramMb().catch(() => undefined);
        own = (await this.deps.ownVramMb?.().catch(() => 0)) ?? 0;
        const pf = preflight(entry, free, own);
        unloadFirst = pf.ok && pf.unloadFirst;
        if (!pf.ok) reason = line(`אין מספיק זיכרון גרפי ל-${entry.name}: צריך ${gb(pf.needMb)}, פנוי ${gb(pf.freeAfterMb)}`, `Not enough graphics memory for ${entry.name}: needs ${gb(pf.needMb)}, ${gb(pf.freeAfterMb)} free`);
      }
      // Skipped while it waited (or while the PC was read): it does not run.
      if (this.state.get(step.id) === "skipped") {
        this.waiting = undefined;
        this.mode = undefined;
        return "next";
      }
      const now = this.now();
      let m = this.mode;
      // A scheduled time that came: start as soon as the PC is free.
      if (m?.kind === "scheduled" && m.at !== undefined && now >= m.at) m = this.mode = { stepId: m.stepId, kind: "wait", since: m.since };
      const holding = !reason && !!m && (m.kind === "hold" || (m.kind === "scheduled" && m.at !== undefined));
      if (!reason && !holding) {
        if (unloadFirst) await this.freeOwnFor();
        this.waiting = undefined;
        this.mode = undefined;
        this.begun = true;
        return "ok";
      }
      m ??= this.mode = { stepId: step.id, kind: this.deps.holdWhenBusy ? "hold" : "auto", since: now };
      if (reason && free === undefined) {
        free = await this.deps.freeVramMb().catch(() => undefined);
        own = (await this.deps.ownVramMb?.().catch(() => 0)) ?? 0;
      }
      const shown: GateText = reason ?? (m.kind === "scheduled" ? line("מתוזמן", "Scheduled") : line("המחשב פנוי עכשיו", "The PC is free now"));
      const pick = pickSmaller(entry, this.deps.models?.() ?? [], free, own);
      const choices: GateBusyChoices = {
        mode: m.kind === "auto" ? "wait" : m.kind,
        ...("entry" in pick ? { smaller: pick.entry.name } : { smallerWhy: pick.why }),
        ...(m.at !== undefined ? { at: m.at } : {}),
        ...(m.afterFree ? { afterFree: true } : {}),
        ...(!reason ? { free: true } : {}),
        since: m.since,
      };
      this.waiting = { stepId: step.id, reason: shown, choices };
      const key = JSON.stringify([shown.en, choices]);
      if (key !== said) {
        said = key;
        this.deps.emit({ phase: "paused", stepId: step.id, reason: shown, choices }, line(`ממתין: ${shown.he}`, `Waiting: ${shown.en}`));
      }
      if (reason) {
        const choice = (await this.deps.onBusy?.(step, reason).catch(() => "wait" as const)) ?? "wait";
        if (choice === "stop") {
          this.waiting = undefined;
          return "stopped";
        }
      }
      await this.nap(BUSY_RECHECK_MS);
    }
  }

  /** Unloads KesherAI's own models to make room, remembering the chat model to load it back after the plan. */
  private async freeOwnFor(): Promise<void> {
    const main = (this.deps.models?.() ?? []).find((m) => m.path && m.loaded && !MEDIA_KINDS.has(m.kind));
    await this.deps.freeOwn?.().catch(() => undefined);
    for (const m of this.deps.models?.() ?? []) if (m.path) m.loaded = false;
    if (main) this.freedMain ??= main;
  }

  /** Loads back the chat model unloaded for a step, when no chat model is loaded now (with its own line on the card). */
  private async reloadMain(): Promise<void> {
    const main = this.freedMain;
    this.freedMain = undefined;
    if (!main || (this.deps.models?.() ?? []).some((m) => m.path && m.loaded)) return;
    this.deps.emit({ phase: "reload", model: main.name, state: "loading", loadSec: main.loadSec }, line(`טוען שוב את ${main.name} (כ-${main.loadSec} שנ׳)`, `Loading ${main.name} again (~${main.loadSec} s)`));
    try {
      await this.deps.gate.run({ en: `Load ${main.name} again`, he: `טעינה חוזרת של ${main.name}` }, () => this.deps.load(main, new AbortController().signal));
      main.loaded = true;
      this.deps.emit({ phase: "reload", model: main.name, state: "ready" }, line(`${main.name} נטען שוב`, `${main.name} is loaded again`));
    } catch {
      this.deps.emit({ phase: "reload", model: main.name, state: "failed" }, line(`לא הצלחתי לטעון שוב את ${main.name}; הוא ייטען בהודעה הבאה`, `Could not load ${main.name} again; it loads with the next message`));
    }
  }

  /** The results of the steps this one depends on. */
  private inputsOf(step: GatePlanStep): Record<string, GateStepResult> {
    return Object.fromEntries(step.dependsOn.filter((d) => this.results[d]).map((d) => [d, this.results[d]!]));
  }
}

/** The answer to a choice when no step waits for room. */
const NOT_WAITING: GateText = { he: "אין שלב שממתין עכשיו", en: "No step is waiting now" };

/** A line in both languages. */
function line(he: string, en: string): GateText {
  return { he, en };
}

/** MB as "9.5 GB". */
function gb(mb: number): string {
  return `${(Math.max(0, mb) / 1024).toFixed(1)} GB`;
}
