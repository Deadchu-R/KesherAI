import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { nextRun, parseSchedule, scheduleText } from "../chat-schedule.js";
import type { FlightQuery, StayQuery } from "./types.js";
import { replaceFile } from "../replace-file.js";
import { TravelDiskRead } from "./disk-read.js";

/**
 * Price watches: a saved route (or stay) with dates and a highest price; KesherAI looks again every few hours
 * (within a budget), keeps the last 60 prices and tells the phone when the price drops. Stored in `travel-watches.json`.
 * A watch made from a saved card ("track the price drop") has its own schedule ("every 6 hours", "daily 09:00", the
 * grammar of chat-schedule.ts), an optional last day, an optional target and drop share; it shows in the unified
 * Scheduled list (`/api/travel/scheduled`), where its time is changed, paused or cancelled without the chat.
 * Search only: nothing here books or pays.
 */

/** Most watches at once. */
export const MAX_WATCHES = 10;
/** Most polls of one watch in a day. */
export const MAX_POLLS_PER_DAY = 4;
/** Price points kept per watch. */
export const MAX_HISTORY = 60;
/** Default hours between polls. */
export const DEFAULT_EVERY_HOURS = 6;
/** Most polls in a day of a watch with its own schedule ("every 1 hours" is the most often). */
export const MAX_SCHEDULED_POLLS_PER_DAY = 24;
/** Default alert thresholds: a drop of 8 % or of 150 shekels. */
export const DEFAULT_DROP = { percent: 8, shekel: 150 } as const;
/** How many looks a watch keeps in its "last checks" log (failed ones included). */
export const MAX_CHECKS = 10;

/** One price seen. */
export interface PricePoint {
  /** When (ms). */
  at: number;
  /** The cheapest price then, in shekels. */
  ils: number;
  /** Who offers it ("Israir 6H", a hotel's name). */
  who?: string;
}

/** One look of a watch, good or not (the "last checks" list of a saved card). */
export interface CheckLog {
  /** When (ms). */
  at: number;
  /** The cheapest price found, in shekels. */
  ils?: number;
  who?: string;
  /** Why the look failed (no key, search failed). */
  error?: string;
  /** This look sent a phone alert: the price went under the target, or dropped. */
  alert?: "drop" | "target";
}

/** A saved watch. */
export interface Watch {
  id: string;
  kind: "flight" | "stay";
  query: FlightQuery | StayQuery;
  /** Tell me when the price is at or under this (shekels); none = only drops. */
  maxIls?: number;
  paused: boolean;
  createdAt: number;
  lastPollAt?: number;
  /** The local day of `pollsToday` ("2026-11-28"). */
  pollDay?: string;
  pollsToday: number;
  history: PricePoint[];
  /** The day an alert last went out (one a day per watch). */
  lastAlertDay?: string;
  /** The last problem (no key, search failed), cleared by the next good poll. */
  lastError?: string;
  /** The trip is over (or its last day passed): the watch stopped by itself. */
  expired?: boolean;
  /** Its own schedule ("every 6 hours", "daily 09:00", "weekdays 08:00", "weekly mon 18:00"); unset: the global wait. */
  schedule?: string;
  /** Next look of a scheduled watch (ms). */
  nextAt?: number;
  /** Stop looking after this day ("YYYY-MM-DD", inclusive). */
  until?: string;
  /** Tell me on a drop of this share (%), instead of the global rule. */
  dropPercent?: number;
  /** The saved card it watches (travel-saved.json). */
  savedId?: string;
  /** A name for the lists ("Wizz Air · TLV → FCO"). */
  title?: string;
  /** The last {@link MAX_CHECKS} looks, oldest first. */
  checks?: CheckLog[];
}

/** What a scheduled price tracking asks for (from a saved card). */
export interface TrackInput {
  kind: Watch["kind"];
  query: FlightQuery | StayQuery;
  /** The schedule text (repeating only). */
  when: string;
  until?: string;
  maxIls?: number;
  dropPercent?: number;
  savedId?: string;
  title?: string;
}

/**
 * Reads a tracking schedule: a repeat of the chat-schedule grammar (a one-time date is refused: a watch repeats).
 *
 * @param when - The text.
 * @param now - The time, ms.
 * @returns The normalized text, or the reason it is refused.
 */
export function trackSchedule(when: unknown, now: number): { when: string } | { error: string } {
  const sc = parseSchedule(when, now);
  if (typeof sc === "string") return { error: sc };
  if (sc.t === "once") return { error: 'A price tracking repeats: give "every N hours", "daily HH:MM", "weekdays HH:MM" or "weekly mon HH:MM".' };
  return { when: scheduleText(sc) };
}

/** @returns The next look of a scheduled watch after `after` (ms). */
export function nextLook(when: string, after: number): number {
  const sc = parseSchedule(when, after);
  return typeof sc === "string" ? after + 6 * 3600_000 : nextRun(sc, after);
}

/** Alert thresholds. */
export interface DropRule {
  percent: number;
  shekel: number;
}

/** @returns The local day "YYYY-MM-DD" of a time. */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** @returns The date the trip starts ("YYYY-MM-DD"). */
function startOf(w: Watch): string {
  return w.kind === "flight" ? (w.query as FlightQuery).depart : (w.query as StayQuery).checkin;
}

/**
 * Whether a watch may be polled now: not paused or over, under today's budget, and the wait since the last poll is up.
 *
 * @param w - The watch.
 * @param now - The time, ms.
 * @param everyHours - Hours between polls.
 * @returns True when it is due.
 */
export function isDue(w: Watch, now: number, everyHours: number): boolean {
  if (w.paused || w.expired) return false;
  if (startOf(w) < dayKey(now)) return false;
  const today = dayKey(now);
  if (w.schedule) {
    if (w.until && w.until < today) return false;
    if (w.pollDay === today && w.pollsToday >= MAX_SCHEDULED_POLLS_PER_DAY) return false;
    return now >= (w.nextAt ?? w.createdAt);
  }
  if (w.pollDay === today && w.pollsToday >= MAX_POLLS_PER_DAY) return false;
  const wait = Math.max(1, everyHours) * 3600_000;
  return w.lastPollAt === undefined || now - w.lastPollAt >= wait;
}

/**
 * Whether a new price is worth an alert: it fell from the last one by the share or the shekels of the rule, or it
 * just went under the highest price the user set. Never twice the same day, never for a rise.
 *
 * @param w - The watch (its history is the earlier prices).
 * @param ils - The new cheapest price.
 * @param rule - The thresholds.
 * @param now - The time, ms.
 * @returns The alert's reason, or undefined for none.
 */
export function detectDrop(w: Watch, ils: number, rule: DropRule, now: number): { reason: "drop" | "target"; from: number; drop: number } | undefined {
  const prev = w.history[w.history.length - 1];
  if (w.lastAlertDay === dayKey(now)) return undefined;
  // A tracked card already under its target at the first look says so at once.
  if (!prev && w.schedule && w.maxIls !== undefined && ils <= w.maxIls) return { reason: "target", from: ils, drop: 0 };
  if (!prev || ils >= prev.ils) return undefined;
  const drop = prev.ils - ils;
  const percent = w.dropPercent ?? rule.percent;
  if ((w.dropPercent === undefined && drop >= rule.shekel) || (drop / prev.ils) * 100 >= percent) return { reason: "drop", from: prev.ils, drop };
  if (w.maxIls !== undefined && ils <= w.maxIls && prev.ils > w.maxIls) return { reason: "target", from: prev.ils, drop };
  return undefined;
}

/** What the store needs from outside. */
export interface WatchDeps {
  /** Looks the price up: the cheapest offer in shekels, or why not. */
  price(w: Watch): Promise<{ ils: number; who: string } | { error: string }>;
  /** Tells the phone. */
  notify(title: string, body: string): Promise<void>;
  /** Thresholds and wait (read on every poll). */
  rule(): DropRule & { everyHours: number };
  now?: () => number;
}

/** The watches, on disk. */
export class TravelWatches {
  private list: Watch[] = [];
  private ready: Promise<void> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private readonly disk = new TravelDiskRead();

  /** @returns The cached watch snapshot kesherd may read, or undefined during changes. */
  diskVersion(): string | undefined {
    return this.busy ? undefined : this.disk.version();
  }

  /**
   * @param file - `travel-watches.json`.
   * @param deps - Price lookup, notifier, thresholds.
   */
  constructor(
    private readonly file: string,
    private readonly deps: WatchDeps,
  ) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private load(): Promise<void> {
    if (this.ready) return this.ready;
    this.disk.invalidate();
    this.ready = readFile(this.file, "utf8").then(
      (t) => {
        const j = JSON.parse(t) as { watches?: Watch[] };
        this.list = Array.isArray(j.watches) ? j.watches.filter((w) => w && typeof w.id === "string" && Array.isArray(w.history)) : [];
        this.disk.loaded(t);
      },
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") this.disk.loaded(null);
      },
    );
    return this.ready;
  }

  private async save(): Promise<void> {
    const persisted = this.disk.changing();
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    const text = JSON.stringify({ watches: this.list }, null, 1);
    await writeFile(tmp, text, { mode: 0o600 });
    await replaceFile(tmp, this.file);
    persisted(text);
  }

  /** @returns All watches (a copy). */
  async all(): Promise<Watch[]> {
    await this.load();
    return this.list.map((w) => ({ ...w, history: [...w.history], ...(w.checks ? { checks: [...w.checks] } : {}) }));
  }

  /**
   * Renames a watch (its saved card was renamed): the lists and the phone alert use the new name.
   *
   * @returns Whether the watch exists.
   */
  async setTitle(id: string, title: string): Promise<boolean> {
    await this.load();
    const w = this.list.find((x) => x.id === id);
    if (!w) return false;
    const t = title.trim().slice(0, 80);
    if (t) w.title = t;
    else delete w.title;
    await this.save();
    return true;
  }

  /**
   * Saves a new watch.
   *
   * @param kind - Flight or stay.
   * @param query - The checked query.
   * @param maxIls - The highest price to be told about (shekels), if any.
   * @returns The watch, or a sentence saying why not (too many).
   */
  async add(kind: Watch["kind"], query: FlightQuery | StayQuery, maxIls?: number): Promise<Watch | string> {
    await this.load();
    if (this.list.filter((w) => !w.expired).length >= MAX_WATCHES) return `Up to ${MAX_WATCHES} price watches at once: delete one in Settings › Travel first.`;
    const w: Watch = { id: randomUUID().slice(0, 8), kind, query, ...(maxIls && maxIls > 0 ? { maxIls: Math.round(maxIls) } : {}), paused: false, createdAt: this.now(), pollsToday: 0, history: [] };
    this.list.push(w);
    await this.save();
    return w;
  }

  /**
   * Starts a scheduled price tracking (a saved card's "track the price drop").
   *
   * @param t - What to track and when.
   * @returns The watch, or why not (too many, a bad schedule or last day).
   */
  async track(t: TrackInput): Promise<Watch | string> {
    await this.load();
    const now = this.now();
    const sc = trackSchedule(t.when, now);
    if ("error" in sc) return sc.error;
    if (t.until !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(t.until) || t.until < dayKey(now))) return "The last day must be a date from today on (YYYY-MM-DD).";
    if (this.list.filter((w) => !w.expired).length >= MAX_WATCHES) return `Up to ${MAX_WATCHES} price watches at once: delete one first.`;
    const w: Watch = {
      id: randomUUID().slice(0, 8), kind: t.kind, query: t.query, paused: false, createdAt: now, pollsToday: 0, history: [],
      schedule: sc.when, nextAt: now,
      ...(t.maxIls && t.maxIls > 0 ? { maxIls: Math.round(t.maxIls) } : {}),
      ...(t.until ? { until: t.until } : {}),
      ...(t.dropPercent && t.dropPercent > 0 && t.dropPercent < 100 ? { dropPercent: Math.round(t.dropPercent) } : {}),
      ...(t.savedId ? { savedId: t.savedId } : {}),
      ...(t.title ? { title: t.title.slice(0, 80) } : {}),
    };
    this.list.push(w);
    await this.save();
    return w;
  }

  /**
   * Changes a watch's schedule (and its last day): a plain watch becomes a scheduled one.
   *
   * @param id - The watch.
   * @param when - The new schedule text.
   * @param until - The new last day ("" clears it; undefined keeps it).
   * @returns The next look and the schedule, a reason it is refused, or undefined when the watch is gone.
   */
  async reschedule(id: string, when: unknown, until?: string): Promise<{ due: number; when: string } | string | undefined> {
    await this.load();
    const w = this.list.find((x) => x.id === id);
    if (!w) return undefined;
    const now = this.now();
    const sc = trackSchedule(when, now);
    if ("error" in sc) return sc.error;
    if (until) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || until < dayKey(now)) return "The last day must be a date from today on (YYYY-MM-DD).";
      w.until = until;
    } else if (until === "") delete w.until;
    w.schedule = sc.when;
    w.nextAt = nextLook(sc.when, now);
    delete w.expired;
    await this.save();
    return { due: w.nextAt, when: sc.when };
  }

  /**
   * Looks at one watch now (the Scheduled list's "Run now").
   *
   * @returns Whether the watch exists.
   */
  async runNow(id: string): Promise<boolean> {
    await this.load();
    const w = this.list.find((x) => x.id === id);
    if (!w) return false;
    this.disk.invalidate();
    if (w.schedule) w.nextAt = 0;
    else delete w.lastPollAt;
    await this.pollDue([id]);
    return true;
  }

  /** @returns Whether the watch existed (paused or resumed). */
  async setPaused(id: string, paused: boolean): Promise<boolean> {
    await this.load();
    const w = this.list.find((x) => x.id === id);
    if (!w) return false;
    w.paused = paused;
    await this.save();
    return true;
  }

  /** @returns Whether the watch existed (deleted). */
  async remove(id: string): Promise<boolean> {
    await this.load();
    const n = this.list.length;
    this.list = this.list.filter((x) => x.id !== id);
    if (this.list.length === n) return false;
    await this.save();
    return true;
  }

  /**
   * Looks at every watch that is due (one at a time, so the providers are not hit in a burst), records the price and
   * alerts the phone on a drop.
   *
   * @param only - Look only at these watches (Run now).
   * @returns How many watches were polled.
   */
  async pollDue(only?: readonly string[]): Promise<number> {
    await this.load();
    if (this.busy) return 0;
    this.busy = true;
    this.disk.invalidate();
    let polled = 0;
    try {
      for (const w of this.list) {
        if (only && !only.includes(w.id)) continue;
        const now = this.now();
        const rule = this.deps.rule();
        if (!w.expired && (startOf(w) < dayKey(now) || (w.until && w.until < dayKey(now)))) {
          w.expired = true;
          continue;
        }
        if (!isDue(w, now, rule.everyHours)) continue;
        if (w.schedule) w.nextAt = nextLook(w.schedule, now);
        polled++;
        // The poll counts against the budget even when it fails, so a broken key is not retried in a loop.
        const day = dayKey(now);
        w.pollsToday = w.pollDay === day ? w.pollsToday + 1 : 1;
        w.pollDay = day;
        w.lastPollAt = now;
        const r = await this.deps.price(w).catch((e: unknown) => ({ error: e instanceof Error ? e.message : "search failed" }));
        if ("error" in r) {
          w.lastError = r.error.slice(0, 200);
          logCheck(w, { at: now, error: w.lastError });
          continue;
        }
        delete w.lastError;
        const hit = detectDrop(w, r.ils, rule, now);
        w.history.push({ at: now, ils: r.ils, who: r.who });
        if (w.history.length > MAX_HISTORY) w.history.splice(0, w.history.length - MAX_HISTORY);
        logCheck(w, { at: now, ils: r.ils, ...(r.who ? { who: r.who } : {}), ...(hit ? { alert: hit.reason } : {}) });
        if (hit) {
          w.lastAlertDay = day;
          await this.deps.notify(`${w.title ?? watchLabel(w)}: ₪${r.ils.toLocaleString("en-US")}`, `${hit.reason === "target" ? "Now under your limit" : `Down ₪${hit.drop.toLocaleString("en-US")}`} (was ₪${hit.from.toLocaleString("en-US")}) · ${r.who}`).catch(() => undefined);
        }
      }
      await this.save();
    } catch (error) {
      this.disk.invalidate();
      throw error;
    } finally {
      this.busy = false;
    }
    return polled;
  }

  /** Starts looking every 10 minutes for watches that are due (the budget decides which are). */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.pollDue().catch(() => undefined), 10 * 60_000);
    this.timer.unref();
  }

  /** Stops the timer. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

/** Adds a look to a watch's "last checks" log, keeping the newest {@link MAX_CHECKS}. */
function logCheck(w: Watch, c: CheckLog): void {
  (w.checks ??= []).push(c);
  if (w.checks.length > MAX_CHECKS) w.checks.splice(0, w.checks.length - MAX_CHECKS);
}

/** @returns A short name for a watch: "TLV → FCO · 2027-03-12". */
export function watchLabel(w: Pick<Watch, "kind" | "query">): string {
  if (w.kind === "flight") {
    const q = w.query as FlightQuery;
    return `${q.from} → ${q.to} · ${q.depart}${q.return ? ` – ${q.return}` : ""}`;
  }
  const q = w.query as StayQuery;
  return `${q.city} · ${q.checkin} – ${q.checkout}`;
}
