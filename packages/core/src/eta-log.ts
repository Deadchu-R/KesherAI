import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AccuracyRecord } from "@kesher/shared";

/** How a finished run ended. */
export type EtaOutcome = "done" | "partial" | "failed" | "stopped";

/**
 * One finished run, numbers and ids only (no title, goal, path or other task text). Extends {@link AccuracyRecord}:
 * `estMs` is the corrected estimate made at the start (0 when none was made, e.g. seeded runs).
 */
export interface EtaLogRecord extends AccuracyRecord {
  taskId: string;
  provider: string;
  model?: string;
  kind: string;
  category?: string;
  /** S, M or L, when known. */
  size?: string;
  estSteps?: number;
  steps?: number;
  /** The estimate made at the start before the accuracy correction (ms). */
  rawEstMs?: number;
  /** Time waited in the queue before the run started (ms), when known. */
  waitedMs?: number;
  attempt: number;
  outcome: EtaOutcome;
  /** When the run ended (ms). */
  endedAt: number;
}

/** The most records kept. */
export const ETA_LOG_MAX = 2000;

const OUTCOMES: readonly string[] = ["done", "partial", "failed", "stopped"];

const records: EtaLogRecord[] = [];
const keys = new Set<string>();
let seeded = false;
let file: string | undefined;

/** One run: a retried task keeps its id (and the caller may not know the attempt), so the end time tells runs apart. */
const keyOf = (r: Pick<EtaLogRecord, "taskId" | "attempt" | "endedAt">): string => `${r.taskId}#${r.attempt}#${r.endedAt}`;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;

function clean(r: unknown): EtaLogRecord | undefined {
  const x = r as Partial<Record<keyof EtaLogRecord, unknown>> | null;
  if (!x || !str(x.taskId) || !str(x.provider) || !str(x.kind) || !num(x.estMs) || !num(x.actualMs) || !num(x.attempt) || !num(x.endedAt)) return undefined;
  if (typeof x.outcome !== "string" || !OUTCOMES.includes(x.outcome)) return undefined;
  return {
    taskId: x.taskId, provider: x.provider, kind: x.kind, estMs: x.estMs, actualMs: x.actualMs, attempt: x.attempt, outcome: x.outcome as EtaOutcome, endedAt: x.endedAt,
    ...(str(x.model) ? { model: x.model } : {}),
    ...(str(x.category) ? { category: x.category } : {}),
    ...(str(x.size) ? { size: x.size } : {}),
    ...(num(x.estSteps) ? { estSteps: x.estSteps } : {}),
    ...(num(x.steps) ? { steps: x.steps } : {}),
    ...(num(x.rawEstMs) ? { rawEstMs: x.rawEstMs } : {}),
    ...(num(x.waitedMs) ? { waitedMs: x.waitedMs } : {}),
  };
}

/** Loads the log from `path` (a missing or broken file starts empty) and writes every change back there. */
export function loadEtaLog(path: string): void {
  file = path;
  records.length = 0;
  keys.clear();
  seeded = false;
  try {
    const j = JSON.parse(readFileSync(path, "utf8")) as { records?: unknown; seeded?: unknown };
    seeded = j.seeded === true;
    for (const r of (Array.isArray(j.records) ? j.records : []).slice(-ETA_LOG_MAX)) {
      const c = clean(r);
      if (c && !keys.has(keyOf(c))) {
        records.push(c);
        keys.add(keyOf(c));
      }
    }
  } catch {
    // None yet, or unreadable: start empty.
  }
}

function save(): void {
  if (!file) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ seeded, records }));
    renameSync(`${file}.tmp`, file);
  } catch {
    // Not saved now: the next change tries again.
  }
}

/**
 * Adds a run unless the same one (task, attempt and end time) is already there; keeps the newest {@link ETA_LOG_MAX}.
 *
 * @returns Whether it was added.
 */
export function logEtaRun(r: EtaLogRecord): boolean {
  return logEtaRuns([r]) > 0;
}

/** Adds several runs with one write; returns how many were new. */
export function logEtaRuns(list: readonly EtaLogRecord[]): number {
  let added = 0;
  for (const r of list) {
    const c = clean(r);
    if (!c || keys.has(keyOf(c))) continue;
    records.push(c);
    keys.add(keyOf(c));
    added++;
  }
  if (!added) return 0;
  for (const old of records.splice(0, Math.max(0, records.length - ETA_LOG_MAX))) keys.delete(keyOf(old));
  save();
  return added;
}

/**
 * Seeds the log once from runs already finished (actual times, no estimate). Later calls do nothing.
 *
 * @returns How many records were added.
 */
export function seedEtaLog(list: readonly EtaLogRecord[]): number {
  if (seeded) return 0;
  seeded = true;
  const n = logEtaRuns(list);
  if (!n) save();
  return n;
}

/** The records kept (oldest first). */
export function etaLog(): readonly EtaLogRecord[] {
  return records;
}

/** Forgets the log and its file (tests). */
export function resetEtaLog(): void {
  records.length = 0;
  keys.clear();
  seeded = false;
  file = undefined;
}

/** How well the estimate fits one provider + kind + size. */
export interface EtaGroupStats {
  provider: string;
  kind: string;
  /** `-` when the size is not known. */
  size: string;
  runs: number;
  medianActualMs: number;
  /** The median of actual / estimate over runs that had an estimate (absent when none had). */
  medianRatio?: number;
  p90ActualMs: number;
}

function median(v: readonly number[]): number {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Nearest-rank 90th percentile. */
function p90(v: readonly number[]): number {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(s.length * 0.9) - 1)]!;
}

/** Per provider + kind + size: runs, median actual time, median of actual / estimate and the 90th percentile of actual time. */
export function etaGroupStats(list: readonly EtaLogRecord[] = records): EtaGroupStats[] {
  const by = new Map<string, EtaLogRecord[]>();
  for (const r of list) {
    const k = JSON.stringify([r.provider, r.kind, r.size ?? "-"]);
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  return [...by.values()].map((g) => {
    const ratios = g.filter((r) => r.estMs > 0 && r.actualMs > 0).map((r) => r.actualMs / r.estMs);
    const actual = g.map((r) => r.actualMs);
    return {
      provider: g[0]!.provider,
      kind: g[0]!.kind,
      size: g[0]!.size ?? "-",
      runs: g.length,
      medianActualMs: median(actual),
      ...(ratios.length ? { medianRatio: median(ratios) } : {}),
      p90ActualMs: p90(actual),
    };
  });
}
