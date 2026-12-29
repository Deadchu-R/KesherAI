/**
 * The app side of kesherd's host calls (docs/KESHERD.md, "Host calls"; RUST_SPLIT.md, "Fast track", W-2): what a group
 * of kesherd asks of the app. {@link KesherdHostChannel} long polls the group's `POST` path, runs each call with the
 * group's own code and posts the answers back (`host_link.rs`). {@link sendKesherd} is the one request every group
 * makes: to a loopback kesherd only, with its token.
 */
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";

/** Where kesherd is and how the app reaches it. */
export interface KesherdWire {
  /** From kesherdTarget (kesherd started by hand). */
  target: KesherdTarget;
  /** The desktop app's own kesherd; used first when it runs. */
  link?: (() => KesherdLink | undefined) | undefined;
  /** The app's data folder. */
  dataDir: string;
  /** fetch (a fake in tests). */
  fetch?: typeof fetch | undefined;
  /** What the group is called in a refusal. */
  name: string;
}

/** One request to kesherd. */
export interface KesherdRequest {
  method: string;
  path: string;
  body?: unknown;
  /** The verified caller, sent as `x-kesher-by`. */
  by?: string | undefined;
  /** The longest wait, in milliseconds. */
  ms: number;
  signal?: AbortSignal | undefined;
}

/** An error with the status a route answers it with. */
export const kesherdFail = (message: string, code: number): Error & { code: number } => Object.assign(new Error(message), { code });

/** One request to a loopback kesherd, with its token; a redirect is refused so no body is sent elsewhere. */
export async function sendKesherd(wire: KesherdWire, req: KesherdRequest): Promise<{ status: number; value: unknown }> {
  const { target } = await pickKesherd(wire.target, wire.link?.());
  if (!target.token || !isLoopbackUrl(target.url)) throw kesherdFail(`${wire.name} (kesherd) is not set up.`, 503);
  let r: Response;
  let text: string;
  try {
    r = await (wire.fetch ?? fetch)(`${target.url}${req.path}`, {
      method: req.method,
      redirect: "error",
      headers: { authorization: `Bearer ${target.token}`, "x-kesher-data": encodeURIComponent(wire.dataDir), ...(req.by ? { "x-kesher-by": encodeURIComponent(req.by) } : {}), ...(req.body === undefined ? {} : { "content-type": "application/json" }) },
      ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }),
      signal: AbortSignal.any([AbortSignal.timeout(req.ms), ...(req.signal ? [req.signal] : [])]),
    });
    text = await r.text();
  } catch {
    // The cause may name the request: only this is told.
    throw kesherdFail(`${wire.name} (kesherd) is not reachable.`, 503);
  }
  let value: unknown;
  try {
    value = text ? JSON.parse(text) : undefined;
  } catch {
    throw kesherdFail(`${wire.name} sent an answer that cannot be read.`, 502);
  }
  return { status: r.status, value };
}

/** What a group gives its channel. */
export interface KesherdHostGroup {
  /** The group's host channel, for example `/v1/task-engine`. */
  path: string;
  /** Runs one call of the group's table; a throw answers it with the error. `signal` ends on `cancel`. */
  run: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
  /** Calls kesherd keeps until the app says it has handled them (`Closed::Keep`): a failed one is not acknowledged. */
  kept: ReadonlySet<string>;
  /** Calls kesherd forgets once handed out (`Closed::Drop`), `cancel` among them. */
  noAck: ReadonlySet<string>;
  /** More of the body of each poll once connected (never of the first: nothing is sent before kesherd answered). */
  extra?: () => Record<string, unknown>;
  /** Set for a group that hands secrets over: {@link KesherdHostChannel.close} says goodbye with this as the body. */
  bye?: () => Record<string, unknown>;
  /** A new connection was made. */
  onConnect?: () => void;
  /** A poll of a connected channel ended. */
  onTurn?: () => void;
  /** The longest pause between two tries while kesherd cannot be reached (default 30 s). */
  retryMaxMs?: number | undefined;
}

type HostCall = { id: number; name: string; args: Record<string, unknown> };
type Done = { id: number; result?: unknown; error?: string };

/** The long poll's wait, in seconds (kesherd's most). */
const WAIT_S = 20;
/** The longest wait for kesherd to take an answer. */
const SEND_MS = 60_000;
/** The longest the goodbye may hold up the app's closing. */
const BYE_MS = 2000;
/** kesherd takes at most 8 MiB an exchange. */
const MAX_ANSWER = 7 * 1024 * 1024;

/** One group's channel: connects with {@link start}, serves calls until {@link close}. */
export class KesherdHostChannel {
  private readonly stopping = new AbortController();
  private looping: Promise<void> | undefined;
  private live = false;
  /** Counts the hellos: a restarted kesherd numbers its calls from 1 again. */
  private hellos = 0;
  private done: Done[] = [];
  private readonly running = new Map<number, AbortController>();

  /**
   * @param wire - Where kesherd is.
   * @param group - The group's path, calls and code.
   */
  constructor(
    private readonly wire: KesherdWire,
    private readonly group: KesherdHostGroup,
  ) {}

  /** Whether kesherd answered the last poll. */
  get connected(): boolean {
    return this.live;
  }

  /** Starts the polls; once. */
  start(): void {
    if (this.stopping.signal.aborted) return;
    this.looping ??= this.loop();
  }

  /** Ends the channel and the calls still running, and says goodbye for a group that has one. */
  async close(): Promise<void> {
    this.stopping.abort();
    this.abortRunning();
    await this.looping;
    if (!this.live || !this.group.bye) return;
    this.live = false;
    // A kesherd that does not hear it drops them by itself once the exchanges stop.
    const body = { bye: true, ...this.group.bye(), wait: 0 };
    await sendKesherd(this.wire, { method: "POST", path: this.group.path, body, ms: BYE_MS }).catch(() => undefined);
  }

  private abortRunning(): void {
    this.running.forEach((r) => r.abort());
    this.running.clear();
  }

  private async exchange(body: Record<string, unknown>, ms: number): Promise<HostCall[]> {
    const r = await sendKesherd(this.wire, { method: "POST", path: this.group.path, body, ms, signal: this.stopping.signal });
    const calls = (r.value as { calls?: unknown } | undefined)?.calls;
    if (r.status !== 200 || !Array.isArray(calls)) throw kesherdFail(`${this.wire.name} is not there.`, 503);
    return calls as HostCall[];
  }

  private async loop(): Promise<void> {
    let pause = 1000;
    while (!this.stopping.signal.aborted) {
      const done = this.done.splice(0);
      try {
        // What is already answered goes first: a hello would send its note again.
        const hello = !this.live && !done.length;
        const extra = this.live ? this.group.extra?.() : {};
        if (hello) {
          // The new connection fails the questions of the last one: their late answers must not meet new ids.
          this.hellos++;
          this.abortRunning();
        }
        const at = Date.now();
        const calls = await this.exchange({ ...(hello ? { hello: true } : {}), ...extra, ...(done.length ? { done } : {}), wait: this.live ? WAIT_S : 0 }, (WAIT_S + 15) * 1000);
        calls.forEach((c) => void this.serve(c));
        if (hello) {
          this.live = true;
          this.group.onConnect?.();
        }
        // Not awaited: kesherd's answer may itself need a host call.
        else if (this.live && !calls.length && Date.now() - at < 200) await this.sleep(200);
        if (this.live) this.group.onTurn?.();
        pause = 1000;
      } catch {
        this.done.unshift(...done);
        this.live = false;
        await this.sleep(pause);
        pause = Math.min(pause * 2, this.group.retryMaxMs ?? 30_000);
      }
    }
  }

  private sleep(ms: number): Promise<void> {
    const signal = this.stopping.signal;
    return new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const end = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", end);
        resolve();
      };
      const timer = setTimeout(end, Math.min(ms, this.group.retryMaxMs ?? ms));
      timer.unref();
      signal.addEventListener("abort", end);
    });
  }

  /** Sends an answer at once, not at the long poll's end. */
  private async flush(): Promise<void> {
    const done = this.done.splice(0);
    if (!done.length) return;
    try {
      (await this.exchange({ done, wait: 0 }, SEND_MS)).forEach((c) => void this.serve(c));
    } catch {
      this.done.unshift(...done);
    }
  }

  private async serve(c: HostCall): Promise<void> {
    if (c.name === "cancel") return this.running.get(Number(c.args?.id))?.abort();
    const stop = new AbortController();
    this.running.set(c.id, stop);
    const hellos = this.hellos;
    let answer: Done;
    try {
      const result = await this.group.run(c.name, c.args ?? {}, stop.signal);
      answer = { id: c.id, result: result ?? null };
      if (Buffer.byteLength(JSON.stringify(answer)) > MAX_ANSWER) answer = { id: c.id, error: "The answer is too large." };
    } catch (e) {
      // A kept note that failed is not acknowledged: the next app gets it again.
      if (this.group.kept.has(c.name)) return;
      answer = { id: c.id, error: e instanceof Error ? e.message.slice(0, 2000) : "failed" };
    } finally {
      if (this.running.get(c.id) === stop) this.running.delete(c.id);
    }
    if (this.group.noAck.has(c.name) || hellos !== this.hellos) return;
    this.done.push(answer);
    await this.flush();
  }
}
