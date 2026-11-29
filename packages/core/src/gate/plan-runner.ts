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
 *   models): the plan pauses with the reason. {@link PlanRunnerDeps.onBusy} is the hook for the later "smaller model /
 *   wait / schedule" choices; without it the plan waits and checks again.
 */
import type { GatePlanStep, GatePlanUpdate, GateStepResult, GateText } from "@kesher/shared";
import type { HeavyLabel } from "../heavy-gate.js";
import { MEDIA_KINDS, preflight, type ManifestEntry } from "./manifest.js";
import { planOrder, type GatePlan } from "./plan.js";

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
  busy(): Promise<GateText | undefined>;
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
}

type StepState = "pending" | "running" | "done" | "failed" | "skipped";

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

  private async go(): Promise<"done" | "stopped" | "cancelled"> {
    const order = planOrder(this.plan.steps) ?? [];
    const total = order.length;
    this.deps.emit({ phase: "start", steps: this.plan.steps }, line(`תוכנית ב-${total} שלבים: ${order.map((s) => s.kind).join(" ← ")}`, `A plan in ${total} steps: ${order.map((s) => s.kind).join(" → ")}`));
    let status: "done" | "stopped" | "cancelled" = "done";
    for (const [i, step] of order.entries()) {
      if (this.whole.signal.aborted) {
        status = "cancelled";
        break;
      }
      if (this.state.get(step.id) === "skipped") {
        this.deps.emit({ phase: "skipped", stepId: step.id, why: "user" }, line(`דילגתי על ${step.kind}`, `Skipped ${step.kind}`));
        continue;
      }
      if (step.dependsOn.some((d) => this.state.get(d) !== "done")) {
        this.state.set(step.id, "skipped");
        this.deps.emit({ phase: "skipped", stepId: step.id, why: "dependency" }, line(`דילגתי על ${step.kind}: שלב שהוא צריך לא הסתיים`, `Skipped ${step.kind}: a step it needs did not finish`));
        continue;
      }
      const ok = await this.runStep(step, i + 1, total);
      if (ok === "cancelled") {
        status = "cancelled";
        break;
      }
      if (ok === "stopped") {
        status = "stopped";
        break;
      }
    }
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

  /** Runs one step with its checks and its one retry. */
  private async runStep(step: GatePlanStep, n: number, total: number): Promise<"ok" | "next" | "stopped" | "cancelled"> {
    const entry = this.deps.model(step.model);
    if (!entry) {
      this.state.set(step.id, "failed");
      this.deps.emit({ phase: "failed", stepId: step.id, error: `Unknown model ${step.model}`, willRetry: false }, line(`אין מודל ${step.model}`, `No model ${step.model}`));
      return "stopped";
    }
    const room = await this.waitForRoom(step, entry);
    if (room !== "ok") return room;
    for (let attempt = 0; attempt < 2; attempt++) {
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
          this.deps.emit({ phase: "skipped", stepId: step.id, why: "user" }, line(`דילגתי על ${step.kind}`, `Skipped ${step.kind}`));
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

  /** Waits until the PC can take the step and its model fits; "stopped" when the busy hook says so. */
  private async waitForRoom(step: GatePlanStep, entry: ManifestEntry): Promise<"ok" | "stopped" | "cancelled"> {
    let said = "";
    for (;;) {
      if (this.whole.signal.aborted) return "cancelled";
      let reason = await this.deps.busy().catch(() => undefined);
      if (!reason && !entry.loaded) {
        const free = await this.deps.freeVramMb().catch(() => undefined);
        const own = (await this.deps.ownVramMb?.().catch(() => 0)) ?? 0;
        const pf = preflight(entry, free, own);
        if (pf.ok && pf.unloadFirst) await this.deps.freeOwn?.().catch(() => undefined);
        if (!pf.ok) reason = line(`אין מספיק זיכרון גרפי ל-${entry.name}: צריך ${gb(pf.needMb)}, פנוי ${gb(pf.freeAfterMb)}`, `Not enough graphics memory for ${entry.name}: needs ${gb(pf.needMb)}, ${gb(pf.freeAfterMb)} free`);
      }
      if (!reason) return "ok";
      if (reason.en !== said) {
        said = reason.en;
        this.deps.emit({ phase: "paused", stepId: step.id, reason }, line(`ממתין: ${reason.he}`, `Waiting: ${reason.en}`));
      }
      const choice = (await this.deps.onBusy?.(step, reason).catch(() => "wait" as const)) ?? "wait";
      if (choice === "stop") return "stopped";
      await (this.deps.sleep ?? pause)(BUSY_RECHECK_MS, this.whole.signal);
    }
  }

  /** The results of the steps this one depends on. */
  private inputsOf(step: GatePlanStep): Record<string, GateStepResult> {
    return Object.fromEntries(step.dependsOn.filter((d) => this.results[d]).map((d) => [d, this.results[d]!]));
  }
}

/** A line in both languages. */
function line(he: string, en: string): GateText {
  return { he, en };
}

/** MB as "9.5 GB". */
function gb(mb: number): string {
  return `${(Math.max(0, mb) / 1024).toFixed(1)} GB`;
}
