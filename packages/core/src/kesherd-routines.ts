/**
 * The routines as the app sees them while kesherd may run them (kesherd-work.ts): each call goes to whoever runs them,
 * so `routines.json` keeps one writer. Once handed over the app's own keeper is never started or asked, even when
 * kesherd does not answer. The routes, and their checks of the caller and of what a routine may name, stay the app's.
 */
import type { WorkSwitch } from "./kesherd-work.js";
import type { Routines } from "./routines.js";

/** What the app asks of the routines. */
export type RoutinesDesk = Pick<Routines, "list" | "save" | "remove" | "runNow" | "onDownload" | "close">;

/**
 * @param own - The app's keeper, not started yet.
 * @param work - The switch.
 * @returns The app's own keeper, started, when nothing is handed to kesherd; else one that asks whoever runs them.
 */
export function routinesDesk(own: RoutinesDesk & Pick<Routines, "start">, work: WorkSwitch): RoutinesDesk {
  const start = () => void own.start().catch((e: unknown) => console.warn(`[routines] ${(e as Error).message}`));
  if (!work.chosen) {
    start();
    return own;
  }
  const decided = work.start("routines", start);
  const via = async <T>(mine: () => T | Promise<T>, path: string, method?: "POST" | "DELETE", body: unknown = {}): Promise<T> => {
    await decided;
    if (!work.handed("routines")) return mine();
    return (await work.request(path, method ? { method, body } : undefined)) as T;
  };
  const one = (id: string) => `/api/routines/${encodeURIComponent(id)}`;
  /** Nobody waits for these two, so a failure is only written down. */
  const unwaited = (what: Promise<unknown>) => void what.catch((e: unknown) => console.warn(`[routines] ${(e as Error).message}`));
  return {
    list: () => via(() => own.list(), "/api/routines"),
    save: (r) => via(() => own.save(r), "/api/routines", "POST", r),
    remove: async (id) => void (await via(() => own.remove(id), one(id), "DELETE")),
    runNow: async (id, extra) => unwaited(via(() => own.runNow(id, extra), `${one(id)}/run`, "POST")),
    onDownload: (label) => unwaited(via(() => own.onDownload(label), "/api/routines/download", "POST", { label })),
    close: () => own.close(),
  };
}
