/**
 * Slice telemetry (task r-20261203-24): one SQLite row per attempt of one slice of a split coding task — which model
 * ran it, whether it passed, whether it was a retry, and whether it was free or what it cost. {@link TelemetrySlices.stats}
 * sums those rows per model — pass rate, retry count and cost/free usage — the numbers a router needs when it picks the
 * model for the next slice.
 *
 * Writes are best effort — telemetry never breaks a run. `node:sqlite` (built into Node 22.13+) needs no package.
 */

import { DatabaseSync } from "node:sqlite";

/** One attempt as {@link TelemetrySlices.log} receives it. */
export interface SliceAttempt {
  /** The model that ran the slice. */
  model: string;
  /** The attempt passed its check. */
  passed: boolean;
  /** Which try this was for the slice: 1 = the first attempt, 2+ = a retry. Default 1. */
  tryNo?: number;
  /** Whether the attempt ran on a free quota (local, trial, free tier). Default false. */
  free?: boolean;
  /** What the attempt cost in money units (0 when it was free). Default 0. */
  cost?: number;
}

/** One model's totals as {@link TelemetrySlices.stats} returns it. */
export interface SliceStat {
  /** The model. */
  model: string;
  /** Attempts logged for the model. */
  runs: number;
  /** Passed attempts ÷ attempts, rounded to 3 decimals (0 with no attempts). */
  passRate: number;
  /** Attempts that were retries (`tryNo` > 1). */
  retries: number;
  /** Attempts on a free quota. */
  free: number;
  /** Attempts that cost money. */
  paid: number;
  /** The summed cost of the attempts. */
  cost: number;
}

/** The `slice_runs` table: one row per attempt (the task, its model, the try, the outcome and the money). */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS slice_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  model TEXT NOT NULL,
  passed INTEGER NOT NULL,
  tryNo INTEGER NOT NULL,
  free INTEGER NOT NULL,
  cost REAL NOT NULL
)`;

/** The slice telemetry database: a small SQLite file holding the `slice_runs` table. */
export class TelemetrySlices {
  /** The open database (tests pass ":memory:"). */
  private readonly db: DatabaseSync;

  /**
   * Opens (or creates) the database and makes sure the table is there.
   *
   * @param file - The database file (":memory:" for tests).
   * @param now - The clock, injectable so tests can fix timestamps.
   */
  constructor(file = ":memory:", private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
  }

  /**
   * Logs one attempt of one slice (best effort: a failed write is ignored, telemetry never breaks a call).
   *
   * @param a - The attempt: the model, whether it passed, which try it was, and its cost/free state.
   */
  log(a: SliceAttempt): void {
    try {
      this.db
        .prepare("INSERT INTO slice_runs (at, model, passed, tryNo, free, cost) VALUES (?, ?, ?, ?, ?, ?)")
        .run(this.now(), a.model, a.passed ? 1 : 0, a.tryNo ?? 1, a.free ? 1 : 0, a.cost ?? 0);
    } catch {
      // Best effort.
    }
  }

  /**
   * The attempts summed per model — how many attempts and how many passed (pass rate), how many were retries, and
   * how many were free or paid and what the paid ones cost.
   *
   * @returns One row per model, the best pass rate first (then the most attempts).
   */
  stats(): SliceStat[] {
    const rows = this.db
      .prepare(
        `SELECT model, COUNT(*) AS runs, COALESCE(SUM(passed), 0) AS passed,
                COALESCE(SUM(CASE WHEN tryNo > 1 THEN 1 ELSE 0 END), 0) AS retries,
                COALESCE(SUM(free), 0) AS free, COALESCE(SUM(cost), 0) AS cost
         FROM slice_runs GROUP BY model`,
      )
      .all() as Array<{ model: string; runs: number; passed: number; retries: number; free: number; cost: number }>;
    return rows
      .map((r) => ({
        model: r.model,
        runs: r.runs,
        passRate: r.runs > 0 ? Math.round((r.passed / r.runs) * 1000) / 1000 : 0,
        retries: r.retries,
        free: r.free,
        paid: r.runs - r.free,
        cost: r.cost,
      }))
      .sort((a, b) => b.passRate - a.passRate || b.runs - a.runs || a.model.localeCompare(b.model));
  }

  /** Closes the database (tests and shutdown). */
  close(): void {
    this.db.close();
  }
}
