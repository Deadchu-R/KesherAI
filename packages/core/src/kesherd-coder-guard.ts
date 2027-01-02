/**
 * The limits of a coding run that the engine in kesherd asks of the app (`coder.run`): the engine sees no step of it,
 * so the app holds it to the request budget, the repeat limit, the stall window and the safety ceiling that its own
 * runner uses (agent-watch.ts).
 */
import { requestBudget, type TaskInboxDeps } from "./inbox-runner.js";
import { limitsFor, RunWatch, stopNote, type StopReason } from "./agent-watch.js";

/** How often the clock is looked at. */
const CHECK_MS = 30_000;

type Coder = NonNullable<TaskInboxDeps["coder"]>;

/**
 * @param coder - The app's coder.
 * @param ask - The run, without its signal and step callback.
 * @param settings - The inbox settings now.
 * @param signal - Ends when the engine cancels the run.
 * @param told - Hears each step, for the task's card.
 * @returns The run's answer; a limit reached stops the run and rejects with the app's stop note.
 */
export async function guardedCoderRun(coder: Coder, ask: Omit<Parameters<Coder["run"]>[0], "signal" | "onStep">, settings: ReturnType<TaskInboxDeps["settings"]>, signal: AbortSignal, told?: Parameters<Coder["run"]>[0]["onStep"]): ReturnType<Coder["run"]> {
  // The task's size is not sent: the budget of a large one, so no run is stopped sooner than the app's runner would.
  const limits = limitsFor(0, { ...settings, maxRequests: requestBudget({ size: "L" }, settings.maxRequests) });
  const watch = new RunWatch(limits, Date.now);
  const guard = new AbortController();
  let why: StopReason | undefined;
  const halt = (r: StopReason | undefined) => {
    if (!r || why) return;
    why = r;
    guard.abort();
  };
  const stopped = new Promise<never>((_, reject) => guard.signal.addEventListener("abort", () => reject(new Error(stopNote(why!, limits))), { once: true }));
  const clock = setInterval(() => void watch.check().then(halt), CHECK_MS);
  clock.unref?.();
  let seen = 0;
  try {
    const run = coder.run({
      ...ask,
      signal: AbortSignal.any([signal, guard.signal]),
      onStep: (n, step) => {
        told?.(n, step);
        for (; seen < n; seen++) halt(watch.step(seen === n - 1 && step ? step : { tool: "step", args: seen }));
      },
    });
    return await Promise.race([run, stopped]);
  } finally {
    clearInterval(clock);
  }
}
