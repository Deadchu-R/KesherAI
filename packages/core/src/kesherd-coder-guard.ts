/**
 * The limits of a coding run that the engine in kesherd asks of the app (`coder.run`): the engine sees no step of it,
 * so the app holds it to the guard its own runner uses (agent-watch.ts): the request budget, the repeat limit, the
 * stall window, the safety ceiling, blocked commands, and the second models' one hint and look.
 */
import { requestBudget, type TaskInboxDeps } from "./inbox-runner.js";
import { limitsFor, parseWatchVerdict, rescuePrompt, RunGuard, RunWatch, stopNote, watchdogPrompt, type AgentStep, type StopReason } from "./agent-watch.js";

/** How often the clock is looked at. */
const CHECK_MS = 30_000;

type Coder = NonNullable<TaskInboxDeps["coder"]>;

/** What the run's guard tells and asks, beside stopping it. */
export interface CoderRunWatch {
  /** Hears each step, for the task's card. */
  told?: (steps: number, step?: AgentStep) => void;
  /** A line for the task's watch log. */
  log?: (line: string) => void;
  /** The small models, for the one hint and the watchdog's look. */
  helpers?: TaskInboxDeps["helpers"];
}

/**
 * @param coder - The app's coder.
 * @param ask - The run, without its signal and step callbacks.
 * @param settings - The inbox settings now.
 * @param signal - Ends when the engine cancels the run.
 * @param watch - Who hears the run and who may help it.
 * @returns The run's answer; a limit reached stops the run and rejects with the app's stop note.
 */
export async function guardedCoderRun(coder: Coder, ask: Omit<Parameters<Coder["run"]>[0], "signal" | "onStep" | "attach">, settings: ReturnType<TaskInboxDeps["settings"]>, signal: AbortSignal, watch: CoderRunWatch = {}): ReturnType<Coder["run"]> {
  // The task's size is not sent: the budget of a large one, so no run is stopped sooner than the app's runner would.
  const limits = limitsFor(0, { ...settings, maxRequests: requestBudget({ size: "L" }, settings.maxRequests) });
  const stop = new AbortController();
  let why: StopReason | undefined;
  let send: ((text: string) => Promise<void>) | undefined;
  const helpers = watch.helpers;
  const goal = ask.title;
  const guard = new RunGuard(
    new RunWatch(limits, Date.now),
    {
      log: (line) => watch.log?.(line),
      stop: (r) => {
        why ??= r;
        stop.abort();
      },
      inject: async (hint) => {
        if (!send) throw new Error("This run cannot take a hint.");
        await send(hint);
      },
      ...(helpers
        ? {
            // The run's text is not checked here for a service that may train, so none of that kind is asked.
            rescue: async ({ reason, steps }) => {
              const r = await helpers.ask({ ...rescuePrompt({ goal, reason, steps }), signal: stop.signal, canTrain: false });
              const hint = r?.text.trim();
              return r && hint ? { hint: hint.slice(0, 800), model: r.model } : undefined;
            },
            look: async ({ steps, files, flags }) => {
              if (!steps.length) return undefined;
              const text = await helpers.look({ ...watchdogPrompt({ goal, allowedPaths: ask.paths?.allowed ?? [], steps, files, flags }), signal: stop.signal });
              return text ? parseWatchVerdict(text) : undefined;
            },
          }
        : {}),
    },
    Date.now,
    undefined,
    undefined,
    ask.worktree,
  );
  const stopped = new Promise<never>((_, reject) => stop.signal.addEventListener("abort", () => reject(new Error(stopNote(why!, limits))), { once: true }));
  const clock = setInterval(() => void guard.tick().catch(() => undefined), CHECK_MS);
  clock.unref?.();
  let seen = 0;
  try {
    const run = coder.run({
      ...ask,
      signal: AbortSignal.any([signal, stop.signal]),
      attach: (s) => {
        send = s;
      },
      onStep: (n, step) => {
        watch.told?.(n, step);
        for (; seen < n; seen++) guard.step(seen === n - 1 && step ? step : { tool: "step", args: seen });
      },
    });
    return await Promise.race([run, stopped]);
  } finally {
    clearInterval(clock);
  }
}
