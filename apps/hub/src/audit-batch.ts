/**
 * Batches audit rows in memory and flushes them to storage at most once per interval. Each flush writes one row per
 * pending audit line (Cloudflare's Durable Objects SQLite counts every INSERT as a row written), but grouping them
 * behind a timer avoids bursts during heavy agent activity that exhaust the free plan's 100,000 rows/day quota.
 *
 * When storage refuses (the daily quota is used up), pending rows are dropped silently: the hub keeps working from
 * memory and the diagnostics ring already records the refusal.
 */
import type { AuditRow, HubStore } from "./store.js";

export interface AuditBatchDeps {
  store: HubStore;
  /** Current time in ms (default `Date.now`). */
  now?: () => number;
  /** Schedules a flush after `ms` (default `setTimeout`, unref'd). */
  schedule?: (fn: () => void, ms: number) => void;
  /** Told when a flush is skipped because storage refused. */
  warn?: (message: string) => void;
}

/** How often pending audit rows are flushed to storage. */
export const AUDIT_FLUSH_MS = 60_000;

/** Pending audit rows are flushed at most this often, even under load. */
export class AuditBatcher {
  private readonly pending: AuditRow[] = [];
  private flushScheduled = false;
  private readonly now: () => number;
  private readonly schedule: (fn: () => void, ms: number) => void;

  constructor(private readonly deps: AuditBatchDeps) {
    this.now = deps.now ?? Date.now;
    this.schedule =
      deps.schedule ??
      ((fn, ms) => {
        const t = setTimeout(fn, ms) as { unref?: () => void };
        t.unref?.();
      });
  }

  /** Queues an audit row for the next flush. */
  add(row: AuditRow): void {
    this.pending.push(row);
    if (!this.flushScheduled) {
      this.flushScheduled = true;
      this.schedule(() => this.flush(), AUDIT_FLUSH_MS);
    }
  }

  /** Writes every pending row to storage and clears the buffer. Safe to call manually (e.g. before shutdown). */
  flush(): void {
    this.flushScheduled = false;
    if (this.pending.length === 0) return;
    const batch = this.pending.splice(0, this.pending.length);
    for (const row of batch) {
      try {
        this.deps.store.audit(row);
      } catch (e) {
        // Storage refused (daily quota): drop the rest silently. The hub keeps working from memory and the
        // diagnostics ring already records the refusal from the guarded store.
        this.deps.warn?.(`audit batch dropped (${e instanceof Error ? e.message : String(e)})`);
        return;
      }
    }
  }

  /** Rows waiting to be flushed (for tests and diagnostics). */
  get pendingCount(): number {
    return this.pending.length;
  }
}