/**
 * The autonomy loop as the app's routes see it while kesherd may run it (kesherd-work.ts): each call goes to whoever
 * runs the loop, so `autonomy.json` keeps one writer. Once handed over the app's own loop is never asked, even when
 * kesherd does not answer. The routes, and their checks of the caller, stay the app's.
 */
import type { AutonomyPr, ReleasePlan } from "@kesher/shared";
import type { AutonomyLoop } from "./autonomy.js";
import type { WorkSwitch } from "./kesherd-work.js";

/** What the app asks of the loop. */
export type AutonomyDesk = Pick<AutonomyLoop, "view" | "act" | "closeStale" | "planNow" | "stop">;

/** A tap may wait for a running pass (60 s in kesherd) and then reach GitHub and git. */
const TAP_MS = 10 * 60_000;

/**
 * @param own - The app's loop, not started yet.
 * @param work - The switch.
 * @param start - Starts the app's loop.
 * @param settings - The settings as saved now (the app writes them; kesherd's copy follows).
 * @returns The app's own loop when nothing is handed to kesherd, else one that asks whoever runs it.
 */
export function autonomyDesk(own: AutonomyDesk, work: WorkSwitch, start: () => void, settings: () => Awaited<ReturnType<AutonomyLoop["view"]>>["settings"] | undefined): AutonomyDesk {
  if (!work.chosen) {
    start();
    return own;
  }
  const decided = work.start("autonomy", start);
  const via = async <T>(mine: () => Promise<T>, path: string, method?: "POST"): Promise<T> => {
    await decided;
    if (!work.handed("autonomy")) return mine();
    return (await work.request(path, method ? { method, body: {} } : undefined, TAP_MS)) as T;
  };
  return {
    view: async () => {
      const v = await via(() => own.view(), "/api/autonomy");
      const now = settings();
      return now && work.handed("autonomy") ? { ...v, settings: now } : v;
    },
    act: (n, action) => via<AutonomyPr>(() => own.act(n, action), `/api/autonomy/prs/${Number(n)}/${action === "merge" ? "merge" : "close"}`, "POST"),
    closeStale: () => via<{ closed: number; failed: number }>(() => own.closeStale(), "/api/autonomy/stale/close", "POST"),
    planNow: () => via<ReleasePlan>(() => own.planNow(), "/api/autonomy/plan-now", "POST"),
    stop: () => own.stop(),
  };
}
