/**
 * The cleaner's delete in kesherd (K81; docs/KESHERD.md, "The cleaner's delete"): only with `kesherd.enabled` on, and
 * only after the route's own checks. kesherd derives the folders itself and takes a request only when it names the same
 * ones. Change both sides together.
 */
import { followRun, type RunStart } from "./kesherd-models.js";
import { askKesherdStore, kesherdStoreSource } from "./kesherd-port.js";
import { cleanSpots } from "./pc-clean.js";
import type { KesherServices } from "./services.js";

/**
 * A start that may have deleted something is never taken for a refusal: only an answer that is not a 200, or nobody
 * listening, is one. A lost or unreadable reply is `"lost"`.
 */
const startClean: RunStart = async (s, body) => {
  const o = kesherdStoreSource(s)();
  if (!o) return "refused";
  try {
    const answer = await askKesherdStore("POST", "/v1/runs", body, s.paths.root, o);
    if (answer?.status !== 200) return "refused";
    const { run } = JSON.parse(answer.body) as { run?: unknown };
    return typeof run === "number" ? run : "lost";
  } catch {
    return "lost";
  }
};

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
  const end = await followRun<{ freed: number; skipped: number }>(s, { kind: "clean-spots", ids: chosen.map((x) => x.id), dirs }, () => undefined, undefined, startClean);
  if (end === "refused") return undefined;
  return typeof end === "object" && end.state === "done" && end.files ? end.files : "unknown";
}
