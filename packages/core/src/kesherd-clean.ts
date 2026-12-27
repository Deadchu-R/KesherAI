/**
 * The cleaner's delete in kesherd (K81; docs/KESHERD.md, "The cleaner's delete"): only with `kesherd.enabled` on, and
 * only after the route's own checks. kesherd derives the folders itself and takes a request only when it names the same
 * ones. Change both sides together.
 */
import { followRun } from "./kesherd-models.js";
import { cleanSpots } from "./pc-clean.js";
import type { KesherServices } from "./services.js";

/**
 * {@link import("./pc-clean.js").cleanSpotsNow}, run in kesherd.
 *
 * @param s - The services.
 * @param ids - The places the person ticked.
 * @param spots - The places (for tests).
 * @returns What was done; undefined when the app must clean (kesherd off, not listening or refusing, or a place that
 *   needs a program closed); `"unknown"` when a run may have started and its end is not known, so the app must not run
 *   it again by itself.
 */
export async function cleanInKesherd(s: Pick<KesherServices, "config" | "paths" | "kesherd">, ids: string[], spots = cleanSpots()): Promise<{ freed: number; skipped: number } | "unknown" | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const chosen = spots.filter((x) => ids.includes(x.id));
  // Which programs run is asked here only (pc-clean.ts).
  if (!chosen.length || chosen.some((x) => x.closeFirst?.length)) return undefined;
  const dirs = chosen.flatMap((x) => x.dirs.map((path) => ({ path, olderThanMs: (x.olderThanHours ?? 0) * 3_600_000 })));
  const end = await followRun<{ freed: number; skipped: number }>(s, { kind: "clean-spots", ids: chosen.map((x) => x.id), dirs }, () => undefined);
  if (end === "refused") return undefined;
  return typeof end === "object" && end.state === "done" && end.files ? end.files : "unknown";
}
