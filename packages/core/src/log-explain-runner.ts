/**
 * Which model answers the Logs page's "Explain" (routes/logs.ts), in order of preference (WORK_LIST Logs l-05).
 *
 * The user's own pick always wins and is the only choice then. Without a pick, the small model on the processor
 * comes first: the run watchdog's role in the CPU pool (cpu-pool.ts, the same small router model the agent-watch
 * helper borrows), so explaining a log never takes the graphics card or a model that is not loaded. When the pool is
 * off, has no watchdog model, is paused for a game or by the processor's limits, the old order follows: the small
 * model beside the main one, the main engine's loaded model, then the chat model when it runs on this computer.
 * Never a cloud model unless picked.
 *
 * Pure: the route passes what it read, so the order is tested without engines.
 */

/** One way to answer: the processor's watchdog role, or a model by its registry id. */
export type ExplainRunner = { kind: "cpu" } | { kind: "model"; id: string; cloud: boolean };

/** What the route read for {@link explainRunners}. */
export interface ExplainFacts {
  /** The model the user picked for Explain, if any. */
  asked?: string;
  /** Where a model id runs ("cloud", "local", ...), or undefined when the registry does not know it. */
  locate: (id: string) => string | undefined;
  /** The CPU pool may take a job now: on, not stopped for a game and not paused by the processor's limits. */
  cpuReady: boolean;
  /** The small model beside the main one, when loaded. */
  beside?: string;
  /** The main engine's loaded model id, when it runs and is not busy loading. */
  main?: string;
  /** The chat model setting. */
  chat?: string;
}

/**
 * The runners to try for Explain, best first; the route tries the next when one fails (for example the pool has no
 * watchdog model on this computer). Empty: nothing local can answer and nothing was picked.
 *
 * @param f - What the route read (see {@link ExplainFacts}).
 * @returns The runners in order.
 */
export function explainRunners(f: ExplainFacts): ExplainRunner[] {
  if (f.asked) {
    const where = f.locate(f.asked);
    return where ? [{ kind: "model", id: f.asked, cloud: where === "cloud" }] : [];
  }
  const out: ExplainRunner[] = [];
  if (f.cpuReady) out.push({ kind: "cpu" });
  const add = (id: string | undefined) => {
    if (id && !out.some((r) => r.kind === "model" && r.id === id)) out.push({ kind: "model", id, cloud: false });
  };
  add(f.beside);
  add(f.main);
  const chatWhere = f.chat ? f.locate(f.chat) : undefined;
  if (chatWhere !== undefined && chatWhere !== "cloud") add(f.chat);
  return out;
}

/**
 * Whether the CPU pool can take an Explain job now, from its status: a game holds background roles (the watchdog
 * would wait for the whole game), the full game mode stops every model, and the processor's "pause" starts no job.
 *
 * @param st - The pool's status (cpu-pool.ts `status()`), or undefined when there is no pool.
 * @param enabled - Whether the pool is switched on (Settings).
 * @param gameBlocks - Whether the shared game signal holds local models now.
 * @returns True when the watchdog role may run a job now.
 */
export function cpuExplainReady(st: { playing: boolean; stopped: boolean; throttle: string } | undefined, enabled: boolean, gameBlocks: boolean): boolean {
  return !!st && enabled && !gameBlocks && !st.playing && !st.stopped && st.throttle !== "pause";
}
