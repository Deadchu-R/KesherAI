/**
 * Which engine runs the task inbox (TR11; docs/KESHERD.md, "The switch"): the app's runner, or the one in kesherd when
 * the owner's settings say so. It is chosen when the app starts, and the owner lock (group-lock.ts) keeps the two apart.
 *
 * Until kesherd is chosen once there is no owner record, and the app's runner is built exactly as before: no lock, no
 * file, no timer. From then on the app's runner is built only while this process holds the lock, so it neither reads
 * nor recovers a queue file that kesherd still works on.
 */
import { claimGroup, hasOwnerRecord, thisComputer, type GroupLock, type LockProbe } from "./group-lock.js";
import type { TaskEngine } from "./inbox-engine.js";

/** How often a waiting app looks whether kesherd gave the inbox up. */
const POLL_MS = 5_000;
/** How often the app writes a new heartbeat while it holds the inbox. */
const BEAT_MS = 60_000;

/** The locks this process holds, by queue file: kept until the process ends, when its runs have ended too. */
const appLocks = new Map<string, GroupLock>();
/** Records that could not be used, already told to the log (a waiting app looks again every few seconds). */
const warned = new Set<string>();

/**
 * @param config - The settings.
 * @returns Whether they hand the task inbox to kesherd: the new engine is on and `taskInbox.engine` says so.
 */
export function kesherdRunsTasks(config: { kesherd: { enabled?: boolean }; taskInbox: { engine?: "app" | "kesherd" | undefined } }): boolean {
  return config.kesherd.enabled === true && config.taskInbox.engine === "kesherd";
}

/**
 * The inbox settings as kesherd is told them: they hand it the inbox only while {@link kesherdRunsTasks}, so turning
 * the new engine off takes the inbox back too.
 *
 * @param config - The settings.
 */
export function kesherdSettings<T extends { engine?: "app" | "kesherd" | undefined }>(config: { kesherd: { enabled?: boolean }; taskInbox: T }): T {
  return kesherdRunsTasks(config) ? config.taskInbox : { ...config.taskInbox, engine: "app" };
}

/** What the switch is given. */
export interface TaskSwitchOptions {
  /** The queue file both engines work on. */
  file: string;
  /** {@link kesherdRunsTasks}. */
  chosen: boolean;
  /** Builds and starts the app's runner; `held` says whether the inbox is still the app's (undefined: no lock). */
  app: (held?: () => boolean) => TaskEngine;
  /** Builds and starts the adapter of the engine in kesherd. */
  kesherd: () => TaskEngine & { close: () => Promise<void> };
  /** Tells the owner that tasks wait for kesherd, or that the app took over from a kesherd that was gone. */
  say: (what: "waiting" | "tookOver") => void;
  /** Tests. */
  pollMs?: number;
  /** Tests. */
  probe?: LockProbe;
}

/** The engine every user of the inbox holds, and its end. */
export interface SeatedTaskEngine {
  engine: TaskEngine;
  /** Ends the switch's timers and the link to kesherd (the app closes). */
  close: () => Promise<void>;
}

/** An engine that can be exchanged under its users; what they registered is registered again. */
function exchangeable(first: TaskEngine): { engine: TaskEngine; take: (next: TaskEngine) => void } {
  let current = first;
  const watchers = new Map<() => void, () => void>();
  let proposals: Parameters<TaskEngine["useDesignProposals"]>[0] | undefined;
  const own: Pick<TaskEngine, "onChange" | "useDesignProposals"> = {
    onChange: (cb) => {
      watchers.set(cb, current.onChange(cb));
      return () => {
        watchers.get(cb)?.();
        watchers.delete(cb);
      };
    },
    useDesignProposals: (list) => {
      proposals = list;
      current.useDesignProposals(list);
    },
  };
  const engine = new Proxy(own as TaskEngine, {
    get: (_, key) => {
      if (key === "onChange" || key === "useDesignProposals") return own[key];
      const value: unknown = Reflect.get(current, key);
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(current) : value;
    },
  });
  return {
    engine,
    take: (next) => {
      current = next;
      if (proposals) next.useDesignProposals(proposals);
      for (const cb of watchers.keys()) {
        watchers.set(cb, next.onChange(cb));
        cb();
      }
    },
  };
}

/** The lock for the app's runner, or undefined while another owner has the inbox (or the record cannot be used). */
function claimForApp(file: string, probe: LockProbe): GroupLock | undefined {
  const kept = appLocks.get(file);
  if (kept?.held()) return kept;
  try {
    const claim = claimGroup(file, "app", probe);
    if (!("lock" in claim)) return undefined;
    appLocks.set(file, claim.lock);
    return claim.lock;
  } catch (e) {
    if (!warned.has(file)) console.warn(`[task-inbox] ${e instanceof Error ? e.message : String(e)}`);
    warned.add(file);
    return undefined;
  }
}

/**
 * @param o - The queue file, the choice and the two engines.
 * @returns The engine of this run of the app.
 */
export function seatTaskEngine(o: TaskSwitchOptions): SeatedTaskEngine {
  const probe = o.probe ?? thisComputer;
  if (o.chosen) {
    // A record must exist before kesherd can get the setting, so that a later run of the app knows to ask.
    if (!hasOwnerRecord(o.file)) {
      const marker = claimForApp(o.file, probe);
      marker?.release();
      appLocks.delete(o.file);
    }
    const engine = o.kesherd();
    return { engine, close: () => engine.close() };
  }
  // Never handed over: the app's runner as it has always been.
  if (!hasOwnerRecord(o.file)) return { engine: o.app(), close: async () => undefined };

  let beat: NodeJS.Timeout | undefined;
  const run = (lock: GroupLock): TaskEngine => {
    if (lock.tookOver?.owner === "kesherd") o.say("tookOver");
    // Said once: a later seat in this process keeps the same lock.
    delete lock.tookOver;
    beat = setInterval(() => void lock.beat(), BEAT_MS);
    beat.unref?.();
    return o.app(() => lock.held());
  };
  const lock = claimForApp(o.file, probe);
  if (lock) {
    const engine = run(lock);
    return { engine, close: async () => clearInterval(beat) };
  }
  // kesherd still has it. The adapter sends it the settings, which now say the app; until it lets go nothing here
  // reads or writes the queue.
  o.say("waiting");
  let holding: (TaskEngine & { close: () => Promise<void> }) | undefined = o.kesherd();
  const seat = exchangeable(holding);
  const poll = setInterval(() => {
    const got = claimForApp(o.file, probe);
    if (!got) return;
    clearInterval(poll);
    const old = holding;
    holding = undefined;
    seat.take(run(got));
    void old?.close().catch(() => undefined);
  }, o.pollMs ?? POLL_MS);
  poll.unref?.();
  return {
    engine: seat.engine,
    close: async () => {
      clearInterval(poll);
      clearInterval(beat);
      await holding?.close();
    },
  };
}
