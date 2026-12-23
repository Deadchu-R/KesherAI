import {
  accuracyFactor,
  estimateCategories,
  estimateTasks,
  runMs,
  type AccuracyRecord,
  type CategoryEstimate,
  type EstimateTask,
  isRealRun,
  type InboxTaskView,
  type RunSample,
  type TaskEstimate, ROLLUP_OPEN } from "@kesher/shared";

/** What the estimate reads of a task: the inbox view plus the kind it is shown with. */
export interface EtaInput {
  id: string;
  t: Pick<InboxTaskView, "status" | "runBy" | "modelUsed" | "model" | "startedAt" | "endedAt" | "steps" | "category">;
  kind: string;
  queuePos?: number;
  estSteps?: number;
}

/** Estimates made while a task was open, kept until it ends to compare with the real run (the PC's own memory, per process). */
const made = new Map<string, number>();
const records: AccuracyRecord[] = [];

/** The records kept so far (newest last), for tests and the accuracy line. */
export function etaAccuracy(): readonly AccuracyRecord[] {
  return records;
}

/** Forgets the kept estimates and records (tests). */
export function resetEtaMemory(): void {
  made.clear();
  records.length = 0;
}

/** How many tasks a provider runs at once: GhostCLI three (the `ghostcli.parallel` default), the others one. */
export const defaultLanes = (provider: string): number => (provider === "ghostcli" ? 3 : 1);

/**
 * The time estimates for every open task and every category, from the finished tasks' measured run times, and the
 * accuracy of earlier estimates. Records estimate vs actual for tasks that ended since the last call.
 */
export function etaOf(inputs: readonly EtaInput[], now: number, lanes: (provider: string) => number = defaultLanes): { tasks: Map<string, TaskEstimate>; categories: CategoryEstimate[]; runMinutes: Map<string, number>; accuracy?: { factor: number; runs: number } } {
  const history: RunSample[] = [];
  for (const i of inputs) {
    const t = i.t;
    if ((t.status !== "done" && t.status !== "partial") || !t.startedAt || !t.endedAt) continue;
    const ran = { ms: t.endedAt - t.startedAt, ...(t.steps ? { steps: t.steps } : {}) };
    if (!isRealRun(ran)) continue;
    history.push({ provider: t.runBy, ...(t.modelUsed || t.model ? { model: t.modelUsed ?? t.model } : {}), kind: i.kind, ...ran });
    const was = made.get(i.id);
    if (was) {
      records.push({ estMs: was, actualMs: t.endedAt - t.startedAt });
      made.delete(i.id);
    }
  }
  if (records.length > 200) records.splice(0, records.length - 200);
  const factor = accuracyFactor(records);
  const open: EstimateTask[] = inputs
    .filter((i) => i.t.status === "running" || i.t.status === "waiting" || i.t.status === "queued")
    .map((i) => ({
      id: i.id,
      provider: i.t.runBy,
      ...(i.t.modelUsed || i.t.model ? { model: i.t.modelUsed ?? i.t.model } : {}),
      kind: i.kind,
      running: i.t.status === "running",
      ...(i.t.startedAt ? { startedAt: i.t.startedAt } : {}),
      ...(i.queuePos ? { queuePos: i.queuePos } : {}),
      ...(i.estSteps ? { estSteps: i.estSteps } : {}),
    }));
  const tasks = new Map(estimateTasks(open, history, now, factor, lanes).map((e) => [e.id, e]));
  for (const o of open) if (o.running && !made.has(o.id)) made.set(o.id, runMs(o, history).ms);
  const catOf = new Map(inputs.map((i) => [i.id, i.t.category ?? "other"]));
  const categories = estimateCategories(open.map((o) => ({ category: catOf.get(o.id)!, runMinutes: runMs(o, history, factor).ms / 60_000 })), now);
  // Every task still to do (held and put-off ones too) by its own run time, for the whole-category rollup.
  const runMinutes = new Map(inputs.filter((i) => ROLLUP_OPEN.has(i.t.status)).map((i) => [i.id, runMs({ provider: i.t.runBy, ...(i.t.modelUsed || i.t.model ? { model: i.t.modelUsed ?? i.t.model } : {}), kind: i.kind, ...(i.estSteps ? { estSteps: i.estSteps } : {}) }, history, factor).ms / 60_000]));
  return { tasks, categories, runMinutes, ...(records.length >= 3 ? { accuracy: { factor, runs: Math.min(30, records.length) } } : {}) };
}
