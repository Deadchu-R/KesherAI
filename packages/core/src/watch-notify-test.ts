/**
 * "Send test notification" for the watch (Settings > Watch, and the chat's `watch-notify-test` card): a real ask
 * notification goes the same way a real one does (the computer, the phone app, the Wear bridge or the watch app's
 * card), and each step reports back so the owner sees where it stopped instead of guessing.
 *
 * Steps (what the screen shows): 1. queued on the computer, 2. delivered to the phone app, 3. bridged to the watch.
 * The phone app reports what it did with the test (`POST /api/phone-push/report`, see {@link cleanReport}); the watch
 * app's own confirmation arrives as a second report (`seen`). Only numbers and short words travel; nothing from the
 * notification's text. No network or timers here: the clock is a parameter, so it is tested on its own.
 */

/** Where the test ask's buttons are recognised (the ask's request id starts with this; notify.ts answers it itself). */
export const WATCH_TEST_PREFIX = "watchtest-";

/** How long the phone has to report, and the watch to confirm a card (ms) before the step says "silent". */
export const REPORT_WAIT_MS = 20_000;

/** How long a test is kept (ms). */
const KEEP_MS = 30 * 60_000;

/** The delays the screen offers (seconds): 10 s gives time to lock the phone, which a watch needs to show a bridged note. */
export const TEST_DELAYS = [0, 10] as const;

/** What the phone app says about its test (validated by {@link cleanReport}). */
export interface PhoneReport {
  /** The phone posted the note (notifications allowed and the channel not muted). */
  shown?: boolean;
  /** The app may post notifications at all. */
  permission?: boolean;
  /** "bridge": the note itself goes to the watch; "card": the watch app's card replaces it; "none": nothing was posted. */
  route?: "bridge" | "card" | "none";
  /** How many watches the phone sees connected. */
  watches?: number;
  /** What the watch app last said about its notification permission; null/absent: never said. */
  watchNotif?: boolean | null;
  /** The watch app showed the card. */
  seen?: boolean;
}

/** A step's state: waiting for news, worked, or stopped here (with a `code` saying why). */
export type StepState = "wait" | "ok" | "fail";

/** One step of the check. `code` is a short stable word the screen turns into Hebrew and English. */
export interface Step {
  state: StepState;
  code: string;
}

/** What the screen shows for a test. */
export interface WatchTestView {
  id: string;
  /** When the notification is (was) sent, ms since 1970. */
  sendAt: number;
  queued: Step;
  phone: Step;
  bridged: Step;
  /** True when no step is waiting any more. */
  done: boolean;
}

interface Trace {
  sendAt: number;
  /** Set once the notifier answered: the channels it went to, or the error. */
  sent?: { channels: string[]; error?: string; at: number };
  report: PhoneReport;
  reportAt?: number;
}

/**
 * Keeps the last few tests and turns what is known into the three steps.
 *
 * @param now - The clock (ms).
 */
export class WatchTestTracker {
  private readonly traces = new Map<string, Trace>();

  /** @param now - The clock (ms). */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Starts a test.
   *
   * @param id - The test's id (`watchtest-…`).
   * @param delaySec - Seconds until it is sent (0 or one of {@link TEST_DELAYS}).
   */
  start(id: string, delaySec: number): void {
    const t = this.now();
    for (const [k, v] of this.traces) if (t - v.sendAt > KEEP_MS) this.traces.delete(k);
    this.traces.set(id, { sendAt: t + delaySec * 1000, report: {} });
  }

  /**
   * The notifier answered (or failed).
   *
   * @param id - The test.
   * @param channels - Where the note went (`app`: the phone app got it; `phone`: through ntfy).
   * @param error - Why it did not go, when it failed.
   */
  sent(id: string, channels: string[], error?: string): void {
    const tr = this.traces.get(id);
    if (tr) tr.sent = { channels, ...(error ? { error } : {}), at: this.now() };
  }

  /**
   * The phone app's report (merged: a later one, such as `seen`, adds to the first).
   *
   * @param id - The test.
   * @param r - What {@link cleanReport} accepted.
   * @returns Whether the id is a known test.
   */
  report(id: string, r: PhoneReport): boolean {
    const tr = this.traces.get(id);
    if (!tr) return false;
    tr.report = { ...tr.report, ...r };
    tr.reportAt ??= this.now();
    return true;
  }

  /**
   * @param id - The test.
   * @returns The three steps now, or undefined for an unknown id.
   */
  view(id: string): WatchTestView | undefined {
    const tr = this.traces.get(id);
    return tr ? viewOf(id, tr, this.now()) : undefined;
  }
}

/**
 * Takes the phone's report from a request body: only the known fields, only the right types.
 *
 * @param body - The parsed JSON body.
 * @returns The clean report, or undefined when it is not an object.
 */
export function cleanReport(body: unknown): PhoneReport | undefined {
  if (!body || typeof body !== "object") return undefined;
  const b = body as Record<string, unknown>;
  const out: PhoneReport = {};
  if (typeof b.shown === "boolean") out.shown = b.shown;
  if (typeof b.permission === "boolean") out.permission = b.permission;
  if (b.route === "bridge" || b.route === "card" || b.route === "none") out.route = b.route;
  if (typeof b.watches === "number" && Number.isFinite(b.watches)) out.watches = Math.max(0, Math.min(20, Math.round(b.watches)));
  // The phone writes the JSON word "null" when the watch never said.
  if (typeof b.watchNotif === "boolean" || b.watchNotif === null) out.watchNotif = b.watchNotif;
  if (b.seen === true) out.seen = true;
  return out;
}

/**
 * The steps from what is known. A step that cannot be reached yet stays "wait"; one that was not answered within
 * {@link REPORT_WAIT_MS} becomes a "fail" with a code that says what is probably wrong.
 *
 * @param id - The test.
 * @param tr - What is known.
 * @param now - The clock (ms).
 */
function viewOf(id: string, tr: Trace, now: number): WatchTestView {
  const r = tr.report;
  const queued: Step = tr.sent?.error ? { state: "fail", code: "send-error" } : tr.sent ? { state: "ok", code: "queued" } : { state: "wait", code: now < tr.sendAt ? "delayed" : "queued" };
  let phone: Step = { state: "wait", code: "waiting" };
  if (queued.state === "fail") phone = { state: "fail", code: "not-sent" };
  else if (tr.sent) phone = tr.sent.channels.includes("app") ? { state: "ok", code: "app" } : tr.sent.channels.includes("phone") ? { state: "fail", code: "ntfy-only" } : { state: "fail", code: "no-phone" };
  let bridged: Step = { state: "wait", code: "waiting" };
  if (phone.state === "fail") bridged = { state: "fail", code: "not-sent" };
  else if (phone.state === "ok") {
    const waited = now - (tr.reportAt ?? tr.sent!.at);
    if (tr.reportAt === undefined) bridged = waited > REPORT_WAIT_MS ? { state: "fail", code: "no-report" } : { state: "wait", code: "waiting" };
    else if (r.permission === false || r.route === "none") bridged = { state: "fail", code: "phone-permission" };
    else if (r.shown === false) bridged = { state: "fail", code: "channel-off" };
    else if (r.watches === 0) bridged = { state: "fail", code: "no-watch" };
    else if (r.watchNotif === false) bridged = { state: "fail", code: "watch-permission" };
    else if (r.route === "card") bridged = r.seen ? { state: "ok", code: "card-seen" } : waited > REPORT_WAIT_MS ? { state: "fail", code: "card-silent" } : { state: "wait", code: "card" };
    else bridged = { state: "ok", code: "bridged" };
  }
  return { id, sendAt: tr.sendAt, queued, phone, bridged, done: queued.state !== "wait" && phone.state !== "wait" && bridged.state !== "wait" };
}
