import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadEtaLog, logEtaRuns, resetEtaLog, seedEtaLog, type EtaLogRecord, type EtaOutcome } from "./eta-log.js";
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
  t: Pick<InboxTaskView, "status" | "runBy" | "modelUsed" | "model" | "startedAt" | "endedAt" | "steps" | "category" | "size" | "addedAt">;
  kind: string;
  queuePos?: number;
  estSteps?: number;
  /** Which try of the task this run is (default 1). */
  attempt?: number;
}

/** Estimates made while a task was open, kept until it ends to compare with the real run (on disk after {@link loadEtaMemory}). */
const made = new Map<string, number>();
/** The same estimates after the accuracy correction of that moment (for the full log). */
const madeCorrected = new Map<string, number>();
const records: AccuracyRecord[] = [];

/** The correction learned for one task's group (provider, kind and size). */
const factorFor = (provider: string, kind: string, size?: string): number => accuracyFactor(records, { provider, kind, ...(size ? { size } : {}) });

let file: string | undefined;

/** How an ended task's status shows in the full log (undefined: not an ended run). */
function outcomeOf(status: string): EtaOutcome | undefined {
  return status === "done" || status === "partial" || status === "failed" ? status : status === "skipped" ? "stopped" : undefined;
}

/**
 * Reads the kept estimates and records from `path` and writes every change back, so the correction survives a restart.
 *
 * @param path - A file in KesherAI's data folder.
 */
export function loadEtaMemory(path: string): void {
  file = path;
  loadEtaLog(join(dirname(path), "eta-log.json"));
  try {
    const j = JSON.parse(readFileSync(path, "utf8")) as { made?: unknown; corrected?: unknown; records?: unknown };
    for (const e of Array.isArray(j.made) ? j.made : []) if (Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "number") made.set(e[0], e[1]);
    for (const e of Array.isArray(j.corrected) ? j.corrected : []) if (Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "number") madeCorrected.set(e[0], e[1]);
    if (Array.isArray(j.records)) records.push(...(j.records as AccuracyRecord[]).filter((r) => typeof r?.estMs === "number" && typeof r.actualMs === "number").slice(-200));
  } catch {
    // None yet, or unreadable: start empty.
  }
}

function saveEtaMemory(): void {
  if (!file) return;
  // Estimates of tasks that never ran to an end (deleted) do not pile up.
  for (const id of [...made.keys()].slice(0, Math.max(0, made.size - 500))) {
    made.delete(id);
    madeCorrected.delete(id);
  }
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ made: [...made], corrected: [...madeCorrected], records }));
    renameSync(`${file}.tmp`, file);
  } catch {
    // Not saved now: the next change tries again.
  }
}

/** The records kept so far (newest last), for tests and the accuracy line. */
export function etaAccuracy(): readonly AccuracyRecord[] {
  return records;
}

/** Forgets the kept estimates and records (tests). */
export function resetEtaMemory(): void {
  made.clear();
  madeCorrected.clear();
  resetEtaLog();
  records.length = 0;
  file = undefined;
}

/** How many tasks a provider runs at once: GhostCLI and Codex three (their `parallel` default), the others one. */
export const defaultLanes = (provider: string): number => (provider === "ghostcli" || provider === "codex" ? 3 : 1);

/**
 * The time estimates for every open task and every category, from the finished tasks' measured run times, and the
 * accuracy of earlier estimates. Records estimate vs actual for tasks that ended since the last call.
 */
export function etaOf(inputs: readonly EtaInput[], now: number, lanes: (provider: string) => number = defaultLanes): { tasks: Map<string, TaskEstimate>; categories: CategoryEstimate[]; runMinutes: Map<string, number>; accuracy?: { factor: number; runs: number } } {
  const history: RunSample[] = [];
  let changed = false;
  const logged: EtaLogRecord[] = [];
  for (const i of inputs) {
    const t = i.t;
    const outcome = outcomeOf(t.status);
    if (!outcome || !t.startedAt || !t.endedAt) continue;
    const actualMs = t.endedAt - t.startedAt;
    const was = made.get(i.id);
    const corrected = madeCorrected.get(i.id) ?? (was ? was * factorFor(t.runBy, i.kind, t.size) : 0);
    logged.push({
      taskId: i.id, provider: t.runBy, ...(t.modelUsed || t.model ? { model: (t.modelUsed ?? t.model)! } : {}), kind: i.kind,
      ...(t.category ? { category: t.category } : {}), ...(t.size ? { size: t.size } : {}),
      ...(i.estSteps ? { estSteps: i.estSteps } : {}), ...(t.steps ? { steps: t.steps } : {}),
      ...(was ? { rawEstMs: was } : {}), estMs: corrected, actualMs,
      ...(t.addedAt && t.startedAt >= t.addedAt ? { waitedMs: t.startedAt - t.addedAt } : {}),
      attempt: i.attempt ?? 1, outcome, endedAt: t.endedAt,
    });
    if (outcome !== "done" && outcome !== "partial") {
      // Kept for the data only: failed and stopped runs stay out of the run history and the correction.
      if (made.delete(i.id)) changed = true;
      madeCorrected.delete(i.id);
      continue;
    }
    const ran = { ms: actualMs, ...(t.steps ? { steps: t.steps } : {}) };
    if (!isRealRun(ran)) continue;
    history.push({ provider: t.runBy, ...(t.modelUsed || t.model ? { model: t.modelUsed ?? t.model } : {}), kind: i.kind, ...ran });
    if (was) {
      records.push({ estMs: was, actualMs, provider: t.runBy, ...(t.modelUsed || t.model ? { model: (t.modelUsed ?? t.model)! } : {}), kind: i.kind, ...(t.size ? { size: t.size } : {}) });
      made.delete(i.id);
      madeCorrected.delete(i.id);
      changed = true;
    }
  }
  // The first call also seeds the log with runs that ended before it existed; later ones add each run once.
  if (!seedEtaLog(logged)) logEtaRuns(logged);
  if (records.length > 200) records.splice(0, records.length - 200);
  const factor = accuracyFactor(records);
  const open: EstimateTask[] = inputs
    .filter((i) => i.t.status === "running" || i.t.status === "waiting" || i.t.status === "queued")
    .map((i) => ({
      id: i.id,
      provider: i.t.runBy,
      ...(i.t.modelUsed || i.t.model ? { model: i.t.modelUsed ?? i.t.model } : {}),
      kind: i.kind,
      ...(i.t.size ? { size: i.t.size } : {}),
      running: i.t.status === "running",
      ...(i.t.startedAt ? { startedAt: i.t.startedAt } : {}),
      ...(i.queuePos ? { queuePos: i.queuePos } : {}),
      ...(i.estSteps ? { estSteps: i.estSteps } : {}),
    }));
  const tasks = new Map(estimateTasks(open, history, now, (o) => factorFor(o.provider, o.kind, o.size), lanes).map((e) => [e.id, e]));
  for (const o of open) {
    if (!o.running || made.has(o.id)) continue;
    const raw = runMs(o, history).ms;
    made.set(o.id, raw);
    madeCorrected.set(o.id, raw * factorFor(o.provider, o.kind, o.size));
    changed = true;
  }
  if (changed) saveEtaMemory();
  const catOf = new Map(inputs.map((i) => [i.id, i.t.category ?? "other"]));
  const categories = estimateCategories(open.map((o) => ({ category: catOf.get(o.id)!, runMinutes: runMs(o, history, factorFor(o.provider, o.kind, o.size)).ms / 60_000 })), now);
  // Every task still to do (held and put-off ones too) by its own run time, for the whole-category rollup.
  const runMinutes = new Map(inputs.filter((i) => ROLLUP_OPEN.has(i.t.status)).map((i) => [i.id, runMs({ provider: i.t.runBy, ...(i.t.modelUsed || i.t.model ? { model: i.t.modelUsed ?? i.t.model } : {}), kind: i.kind, ...(i.estSteps ? { estSteps: i.estSteps } : {}) }, history, factorFor(i.t.runBy, i.kind, i.t.size)).ms / 60_000]));
  return { tasks, categories, runMinutes, ...(records.length >= 3 ? { accuracy: { factor, runs: Math.min(30, records.length) } } : {}) };
}
