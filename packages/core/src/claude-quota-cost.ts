/** Keeps the quota readings and Claude run times on disk, so the cost per agent-hour is measured across restarts. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { addQuotaSample, claudeRunsOf, measureClaudeCost, type ClaudeCostMeasure, type ClaudeQuota, type QuotaHistory, type RunRecord } from "@kesher/shared";

function load(file: string): QuotaHistory {
  try {
    const j = JSON.parse(readFileSync(file, "utf8")) as Partial<QuotaHistory>;
    return {
      samples: Array.isArray(j.samples) ? j.samples.filter((s) => typeof s?.at === "number") : [],
      runs: Array.isArray(j.runs) ? j.runs.filter((r) => typeof r?.startedAt === "number" && typeof r.endedAt === "number") : [],
    };
  } catch {
    return { samples: [], runs: [] };
  }
}

/**
 * @param file - The history file.
 * @returns A function that records the reading and the task records' Claude runs, and gives the measurement so far.
 */
export function quotaCostRecorder(file: string): (quota: ClaudeQuota | undefined, tasks: readonly RunRecord[], now: number) => ClaudeCostMeasure {
  let history: QuotaHistory | undefined;
  return (quota, tasks, now) => {
    history ??= load(file);
    const next = addQuotaSample(history, quota, claudeRunsOf(tasks, now));
    history = next.history;
    if (next.changed) {
      try {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(`${file}.tmp`, JSON.stringify(history));
        renameSync(`${file}.tmp`, file);
      } catch {
        // Not saved now: the next change tries again, and the measurement still works in memory.
      }
    }
    return measureClaudeCost(history);
  };
}
