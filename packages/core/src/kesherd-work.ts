/**
 * Who runs a work loop, the app or kesherd (UA-29, docs/RUST_SPLIT.md "UA"). The app runs every loop unless
 * `kesherd.enabled` is on, `kesherd.owners.agents` is `kesherd` and the task inbox runs in kesherd too; otherwise
 * {@link workSwitch} only calls the loop's own start, at once. Else kesherd is asked which loops it can run
 * (`GET /api/work/owner`, again for a little while when it does not answer yet) and each of those is handed over
 * (`POST /api/work/release`), renewed while the app runs.
 *
 * Both sides must never feed at once: once a hand-over is sent, the app does not start that loop, even when the answer
 * is lost. A loop can then rest until the next start, never run twice. kesherd's side: `work/owner.rs`.
 */
import type { KesherConfig } from "./config.js";
import { askKesherdRoute, kesherdAddress, type KesherdPortOptions, type KesherdRequest } from "./kesherd-port.js";
import { kesherdTarget, type KesherdLink } from "./kesherd-probe.js";
import { kesherdRunsTasks } from "./task-engine-switch.js";

/** The loops with a host in kesherd; it offers only those it can run whole (`work/seated.rs`). */
export type WorkLoop = "night-self-check" | "self-work-watchdog" | "work-feeder" | "autonomy" | "routines" | "lead-morning" | "lead-session" | "resume-card";

/** How often a hand-over is renewed; kesherd drops it after 45 seconds (`LEASE_MS` in `work/owner.rs`). */
export const RENEW_MS = 15_000;

/**
 * How often a kesherd that does not answer, or offers nothing yet, is asked again: it offers only once the app's channel
 * has reached it with the settings, and that channel starts after the first loops ask.
 */
export const ASK_TRIES = 15;
/** The wait between those. */
export const ASK_WAIT_MS = 2000;

/** What the switch reads. */
export interface WorkSwitchOptions {
  config: { kesherd: KesherConfig["kesherd"]; taskInbox: Pick<KesherConfig["taskInbox"], "engine"> };
  dataDir: string;
  /** The desktop app's own kesherd, when there is one. */
  link?: () => KesherdLink | undefined;
  /** A self-work worker keeps its own loops. */
  worker?: boolean;
  /** fetch and the renewal period (tests). */
  fetch?: typeof fetch;
  renewMs?: number;
  /** The wait before kesherd is asked again (tests). */
  askWaitMs?: number;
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
  /** Whether this loop was handed to kesherd, so the app must not write its files. */
  handed(loop: WorkLoop): boolean;
  /** Whether the settings hand any loop to kesherd; false: every loop is the app's, as before. */
  readonly chosen: boolean;
  /**
   * A route of a handed-over loop. Call it only after the app's own checks of the caller.
   *
   * @param path - The app's own path, the same in kesherd.
   * @param send - The method and body, for a request that is not a GET.
   * @param timeoutMs - How long to wait.
   * @returns The answer's JSON.
   * @throws Error with `code`: kesherd's refusal, or 503 when it did not answer. The app never does the work itself.
   */
  request(path: string, send?: KesherdRequest, timeoutMs?: number): Promise<unknown>;
  /** Stops renewing: kesherd drops what it holds. */
  stop(): void;
}

/**
 * @param o - The settings as the app started, and where kesherd is.
 * @returns The switch.
 */
export function workSwitch(o: WorkSwitchOptions): WorkSwitch {
  const owners = (o.config.kesherd as { owners?: Record<string, string> } | undefined)?.owners;
  // The loops work on kesherd's task inbox, so without it they stay here.
  const chosen = !o.worker && owners?.agents === "kesherd" && kesherdRunsTasks(o.config);
  const gone = new Set<WorkLoop>();
  const timers: Array<ReturnType<typeof setInterval>> = [];
  let stopped = false;
  const options = (): KesherdPortOptions => {
    const link = o.link?.();
    return { enabled: true, target: kesherdTarget(o.config.kesherd, process.env), ...(link ? { link } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) };
  };
  /** The names in the answer's `key`; undefined without a readable answer. */
  const ask = async (path: string, key: "loops" | "taken", send?: KesherdRequest): Promise<string[] | undefined> => {
    // kesherd answers these two to the app on this computer only, which names itself (`port/work_owner.rs`).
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
  const offer = async (): Promise<string[] | undefined> => {
    for (let left = ASK_TRIES; ; left--) {
      const names = await ask("/api/work/owner", "loops");
      if (names?.length || left <= 1 || stopped) return names;
      await new Promise((done) => setTimeout(done, o.askWaitMs ?? ASK_WAIT_MS).unref?.());
    }
  };
  const request = async (path: string, send?: KesherdRequest, timeoutMs = 60_000): Promise<unknown> => {
    const unanswered = () => Object.assign(new Error("kesherd did not answer; nothing was done here."), { code: 503, statusCode: 503 });
    const at = await kesherdAddress(path, options());
    if (!at) throw unanswered();
    let status: number;
    let body: unknown;
    try {
      const headers = { authorization: `Bearer ${at.token}`, "x-kesher-by": "pc", "x-kesher-data": encodeURIComponent(o.dataDir), ...(send ? { "content-type": "application/json" } : {}) };
      const response = await (o.fetch ?? fetch)(at.url, { headers, ...(send ? { method: send.method, body: JSON.stringify(send.body) } : {}), signal: AbortSignal.timeout(timeoutMs) });
      status = response.status;
      body = await response.json();
    } catch {
      throw unanswered();
    }
    if (status === 200) return body;
    const why = (body as { error?: unknown } | null)?.error;
    throw Object.assign(new Error(typeof why === "string" ? why : `kesherd answered ${status}.`), { code: status, statusCode: status });
  };
  return {
    chosen,
    request,
    handed: (loop) => gone.has(loop),
    async start(loop, own) {
      if (!chosen) return own();
      // Nothing was handed over yet, so without an offer the loop is safely the app's.
      if (!(await offer())?.includes(loop)) return void (stopped || own());
      const taken = await release(loop);
      if (taken && !taken.includes(loop)) return void (stopped || own());
      if (!taken) console.warn(`[work] kesherd did not confirm "${loop}": it rests until the app starts again.`);
      gone.add(loop);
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
