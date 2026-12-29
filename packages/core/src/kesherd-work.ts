/**
 * Who runs a work loop, the app or kesherd (UA-29, docs/RUST_SPLIT.md "UA"). The app runs every loop unless
 * `kesherd.enabled` is on and `kesherd.owners.agents` is `kesherd`; with the settings as they are, {@link workSwitch}
 * only calls the loop's own start, at once. Otherwise kesherd is asked once which loops it can run
 * (`GET /api/work/owner`) and each of those is handed over (`POST /api/work/release`), renewed while the app runs.
 *
 * Both sides must never feed at once: once a hand-over is sent, the app does not start that loop, even when the answer
 * is lost. A loop can then rest until the next start, never run twice. kesherd's side: `work/owner.rs`.
 *
 * What a handed-over loop still needs of the app it asks over `POST /v1/work-host` (`work/link.rs`); the app answers
 * only after a hand-over, with the {@link WorkCalls} given here.
 */
import type { KesherConfig } from "./config.js";
import { KesherdHostChannel } from "./kesherd-host.js";
import { askKesherdRoute, type KesherdPortOptions, type KesherdRequest } from "./kesherd-port.js";
import { kesherdTarget, type KesherdLink } from "./kesherd-probe.js";
import type { WatchdogDeps } from "./self-work-watchdog.js";

/** The loops kesherd has a host for. */
export type WorkLoop = "night-self-check" | "self-work-watchdog";

/** How often a hand-over is renewed; kesherd drops it after 45 seconds (`LEASE_MS` in `work/owner.rs`). */
export const RENEW_MS = 15_000;

/** The app's code behind kesherd's calls, by name (`CALLS` in `work/link.rs`). */
export type WorkCalls = Record<string, (args: Record<string, unknown>) => unknown>;

/** The self-work watchdog's calls from the parts the app's own watchdog uses, so both do the same. */
export function watchdogCalls(d: Pick<WatchdogDeps, "run" | "busy" | "restart" | "notify">): WorkCalls {
  return {
    "selfWork.run": async () => (await d.run()) ?? null,
    busy: () => d.busy(),
    "selfWork.restart": (a) => d.restart(String(a.why ?? "")),
    notify: (a) => d.notify(String(a.notify ?? ""), String(a.body ?? "")),
  };
}

/** What the switch reads. */
export interface WorkSwitchOptions {
  config: Pick<KesherConfig, "kesherd">;
  dataDir: string;
  /** The desktop app's own kesherd, when there is one. */
  link?: () => KesherdLink | undefined;
  /** A self-work worker keeps its own loops. */
  worker?: boolean;
  /** What a loop handed over here may ask of the app. */
  calls?: WorkCalls;
  /** fetch and the renewal period (tests). */
  fetch?: typeof fetch;
  renewMs?: number;
}

/** The switch of one app run. */
export interface WorkSwitch {
  /**
   * Starts the app's loop, unless kesherd takes it.
   *
   * @param loop - Which.
   * @param own - The app's own start.
   * @returns When it is decided.
   */
  start(loop: WorkLoop, own: () => void): Promise<void>;
  /** Stops renewing: kesherd drops what it holds. */
  stop(): void;
}

/**
 * @param o - The settings as the app started, and where kesherd is.
 * @returns The switch.
 */
export function workSwitch(o: WorkSwitchOptions): WorkSwitch {
  const owners = (o.config.kesherd as { owners?: Record<string, string> } | undefined)?.owners;
  const chosen = !o.worker && o.config.kesherd?.enabled === true && owners?.agents === "kesherd";
  const timers: Array<ReturnType<typeof setInterval>> = [];
  let channel: KesherdHostChannel | undefined;
  let stopped = false;
  const options = (): KesherdPortOptions => {
    const link = o.link?.();
    return { enabled: true, target: kesherdTarget(o.config.kesherd, process.env), ...(link ? { link } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) };
  };
  /** The names in the answer's `key`; undefined without a readable answer. */
  const ask = async (path: string, key: "loops" | "taken", send?: KesherdRequest): Promise<string[] | undefined> => {
    // `pc`: the app's own word that this computer asks (kesherd refuses the work routes without it).
    const body = await askKesherdRoute(path, o.dataDir, options(), { "x-kesher-by": "pc" }, send);
    if (body === undefined) return undefined;
    try {
      const names = (JSON.parse(body) as Record<string, unknown>)[key];
      return Array.isArray(names) ? names.filter((n): n is string => typeof n === "string") : undefined;
    } catch {
      return undefined;
    }
  };
  const release = (loop: WorkLoop) => ask("/api/work/release", "taken", { method: "POST", body: { loops: [loop] } });
  /** Answers kesherd's calls from now on. */
  const listen = () => {
    const calls = o.calls;
    if (!calls || channel) return;
    channel = new KesherdHostChannel(
      { target: kesherdTarget(o.config.kesherd, process.env), link: o.link, dataDir: o.dataDir, fetch: o.fetch, name: "The work loops" },
      {
        path: "/v1/work-host",
        run: async (name, args) => {
          if (!Object.hasOwn(calls, name)) throw new Error("Not a call of the work loops.");
          return calls[name]!(args);
        },
        kept: new Set(["notify"]),
        noAck: new Set(["cancel"]),
      },
    );
    channel.start();
  };
  return {
    async start(loop, own) {
      if (!chosen) return own();
      // Nothing was handed over yet, so without an offer the loop is safely the app's.
      if (!(await ask("/api/work/owner", "loops"))?.includes(loop)) return void (stopped || own());
      const taken = await release(loop);
      if (taken && !taken.includes(loop)) return void (stopped || own());
      if (!taken) console.warn(`[work] kesherd did not confirm "${loop}": it rests until the app starts again.`);
      if (stopped) return;
      listen();
      const timer = setInterval(() => void release(loop), o.renewMs ?? RENEW_MS);
      timer.unref?.();
      timers.push(timer);
    },
    stop() {
      stopped = true;
      timers.splice(0).forEach(clearInterval);
      void channel?.close();
    },
  };
}
