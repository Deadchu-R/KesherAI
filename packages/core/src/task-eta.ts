import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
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

/** Estimates made while a task was open, kept until it ends to compare with the real run (on disk after {@link loadEtaMemory}). */
const made = new Map<string, number>();
const records: AccuracyRecord[] = [];

let file: string | undefined;

/**
 * Reads the kept estimates and records from `path` and writes every change back, so the correction survives a restart.
 *
 * @param path - A file in KesherAI's data folder.
 */
export function loadEtaMemory(path: string): void {
  file = path;
  try {
    const j = JSON.parse(readFileSync(path, "utf8")) as { made?: unknown; records?: unknown };
    for (const e of Array.isArray(j.made) ? j.made : []) if (Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "number") made.set(e[0], e[1]);
    if (Array.isArray(j.records)) records.push(...(j.records as AccuracyRecord[]).filter((r) => typeof r?.estMs === "number" && typeof r.actualMs === "number").slice(-200));
  } catch {
    // None yet, or unreadable: start empty.
  }
}

function saveEtaMemory(): void {
  if (!file) return;
  // Estimates of tasks that never ran to an end (deleted) do not pile up.
  for (const id of [...made.keys()].slice(0, Math.max(0, made.size - 500))) made.delete(id);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ made: [...made], records }));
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
      changed = true;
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
  for (const o of open) {
    if (!o.running || made.has(o.id)) continue;
    made.set(o.id, runMs(o, history).ms);
    changed = true;
  }
  if (changed) saveEtaMemory();
  const catOf = new Map(inputs.map((i) => [i.id, i.t.category ?? "other"]));
  const categories = estimateCategories(open.map((o) => ({ category: catOf.get(o.id)!, runMinutes: runMs(o, history, factor).ms / 60_000 })), now);
  // Every task still to do (held and put-off ones too) by its own run time, for the whole-category rollup.
  const runMinutes = new Map(inputs.filter((i) => ROLLUP_OPEN.has(i.t.status)).map((i) => [i.id, runMs({ provider: i.t.runBy, ...(i.t.modelUsed || i.t.model ? { model: i.t.modelUsed ?? i.t.model } : {}), kind: i.kind, ...(i.estSteps ? { estSteps: i.estSteps } : {}) }, history, factor).ms / 60_000]));
  return { tasks, categories, runMinutes, ...(records.length >= 3 ? { accuracy: { factor, runs: Math.min(30, records.length) } } : {}) };
}
