/**
 * Who runs a work loop, the app or kesherd (UA-29, docs/RUST_SPLIT.md "UA"). The app runs every loop unless
 * `kesherd.enabled` is on and `kesherd.owners.agents` is `kesherd`; with the settings as they are, {@link workSwitch}
 * only calls the loop's own start, at once. Otherwise kesherd is asked once which loops it can run
 * (`GET /api/work/owner`) and each of those is handed over (`POST /api/work/release`), renewed while the app runs.
 *
 * Both sides must never feed at once: once a hand-over is sent, the app does not start that loop, even when the answer
 * is lost. A loop can then rest until the next start, never run twice. kesherd's side: `work/owner.rs`.
 */
import type { KesherConfig } from "./config.js";
import { askKesherdRoute, type KesherdPortOptions, type KesherdRequest } from "./kesherd-port.js";
import { kesherdTarget, type KesherdLink } from "./kesherd-probe.js";

/** The loops kesherd has a host for. */
export type WorkLoop = "night-self-check" | "self-work-watchdog";

/** How often a hand-over is renewed; kesherd drops it after 45 seconds (`LEASE_MS` in `work/owner.rs`). */
export const RENEW_MS = 15_000;

/** What the switch reads. */
export interface WorkSwitchOptions {
  config: Pick<KesherConfig, "kesherd">;
  dataDir: string;
  /** The desktop app's own kesherd, when there is one. */
  link?: () => KesherdLink | undefined;
  /** A self-work worker keeps its own loops. */
  worker?: boolean;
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
  let stopped = false;
  const options = (): KesherdPortOptions => {
    const link = o.link?.();
    return { enabled: true, target: kesherdTarget(o.config.kesherd, process.env), ...(link ? { link } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) };
  };
  /** The names in the answer's `key`; undefined without a readable answer. */
  const ask = async (path: string, key: "loops" | "taken", send?: KesherdRequest): Promise<string[] | undefined> => {
    const body = await askKesherdRoute(path, o.dataDir, options(), {}, send);
    if (body === undefined) return undefined;
    try {
      const names = (JSON.parse(body) as Record<string, unknown>)[key];
      return Array.isArray(names) ? names.filter((n): n is string => typeof n === "string") : undefined;
    } catch {
      return undefined;
    }
  };
  const release = (loop: WorkLoop) => ask("/api/work/release", "taken", { method: "POST", body: { loops: [loop] } });
  return {
    async start(loop, own) {
      if (!chosen) return own();
      // Nothing was handed over yet, so without an offer the loop is safely the app's.
      if (!(await ask("/api/work/owner", "loops"))?.includes(loop)) return void (stopped || own());
      const taken = await release(loop);
      if (taken && !taken.includes(loop)) return void (stopped || own());
      if (!taken) console.warn(`[work] kesherd did not confirm "${loop}": it rests until the app starts again.`);
      if (stopped) return;
      const timer = setInterval(() => void release(loop), o.renewMs ?? RENEW_MS);
      timer.unref?.();
      timers.push(timer);
    },
    stop() {
      stopped = true;
      timers.splice(0).forEach(clearInterval);
    },
  };
}
