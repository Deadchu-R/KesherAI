/**
 * The usage log read by kesherd (docs/KESHERD.md, "The usage log"): with `kesherd.enabled` on, kesherd reads, filters
 * and totals the daily files off the app's event loop (`port/usage_log.rs`; the same rules as usage-log.ts).
 */
import { askKesherdFor, type KesherdServices } from "./kesherd-port.js";
import { byDayThenExecutor, type UsageDay, type UsageEntry, type UsageQuery } from "./usage-log.js";

/**
 * GET /api/usage-log from kesherd. Call it only after the app's own checks of the caller.
 *
 * @param q - The parsed query.
 * @param s - The services.
 * @returns The entries and totals; undefined when the app must read the log itself.
 */
export async function usageLogFromKesherd(q: UsageQuery, s: KesherdServices): Promise<{ entries: UsageEntry[]; totals: UsageDay[] } | undefined> {
  const text = await askKesherdFor("/api/usage-log", s, undefined, { method: "POST", body: q }, 11_000);
  if (text === undefined) return undefined;
  try {
    const r = JSON.parse(text) as { entries: UsageEntry[]; totals: UsageDay[] };
    return Array.isArray(r.entries) && Array.isArray(r.totals) ? { entries: r.entries, totals: r.totals.sort(byDayThenExecutor) } : undefined;
  } catch {
    return undefined;
  }
}
