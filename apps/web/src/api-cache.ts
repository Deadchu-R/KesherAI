/**
 * Fewer, shared reads for the interface (0.6.572: about 20 endpoints were asked every few seconds by pages that
 * stay mounted, each answer a request to the PC, and in remote a trip through the relay).
 *
 * - Two pages asking the same GET at the same moment share one request.
 * - Slow-changing data (downloads, journal, updates, guard, pair, appearance...) is answered from the last reading for
 *   a few seconds to a minute while the tab is visible, and for two minutes while it is hidden.
 * - Any change (POST, PUT, PATCH, DELETE) drops every saved reading, so what the user just did shows at once.
 * - A request with `cache: "no-store"` or an abort signal always goes to the PC.
 */

/** How long a reading of a path may be reused while the tab is visible (ms); `[pattern, ms]`. */
export const SLOW_PATHS: ReadonlyArray<readonly [RegExp, number]> = [
  [/^\/api\/downloads(\?|$)/, 3_000],
  [/^\/api\/journal(\/|\?|$)/, 30_000],
  [/^\/api\/updates\/ready(\?|$)/, 60_000],
  [/^\/api\/remote-desktop(\?|$)/, 10_000],
  [/^\/api\/guard(\?|$)/, 15_000],
  [/^\/api\/pair(\?|$)/, 30_000],
  [/^\/api\/agent-overlay(\?|$)/, 8_000],
  [/^\/api\/appearance(\?|$)/, 60_000],
  // Asked once ahead of the first screen (main.tsx): the welcome card and the start screen reuse that answer.
  [/^\/api\/onboarding(\?|$)/, 5_000],
  [/^\/api\/lead-chat\/morning(\?|$)/, 60_000],
  [/^\/api\/inbox(\?|$)/, 15_000],
  [/^\/api\/approvals(\?|$)/, 5_000],
  [/^\/api\/self-work(\?|$)/, 10_000],
  // 2026-12-06 (the phone in remote barely answered while the PC was loaded): the lists that the task inbox page, the
  // lead panel, the side list and the runs page each read on their own now share one reading for a few seconds. Only
  // the list paths (a single conversation, task or run is still read fresh).
  [/^\/api\/conversations(\?|$)/, 5_000],
  [/^\/api\/task-inbox(\?|$)/, 2_500],
  [/^\/api\/runs(\?|$)/, 3_000],
];

/** The most readings the cache keeps; the oldest go first. */
export const MAX_SAVED = 100;

/** How long a reading of a slow path may be reused while the tab is hidden (ms). */
export const HIDDEN_REUSE_MS = 120_000;

/**
 * How long a path's last reading may be reused.
 *
 * @param path - The request path with its query.
 * @param hidden - Whether the tab is hidden.
 * @param rand - A number in [0, 1) for the jitter (tests pass a fixed one); the time varies by up to 10 % so pollers
 *   that started together drift apart.
 * @returns Milliseconds; 0 for a path that is not a slow one.
 */
export function reuseMs(path: string, hidden: boolean, rand: number = Math.random()): number {
  const hit = SLOW_PATHS.find(([re]) => re.test(path));
  if (!hit) return 0;
  return Math.round((hidden ? Math.max(hit[1], HIDDEN_REUSE_MS) : hit[1]) * (0.9 + rand * 0.2));
}

/** Shares and remembers GET answers; one instance serves the whole interface ({@link getCache}). */
export class GetCache {
  private flying = new Map<string, Promise<unknown>>();
  private saved = new Map<string, { at: number; value: unknown }>();
  /** Counts changes: a request that started before one must not be saved after it. */
  private gen = 0;

  /**
   * @param now - The clock (tests).
   * @param hidden - Whether the tab is hidden.
   */
  constructor(private readonly now: () => number = Date.now, private readonly hidden: () => boolean = () => typeof document !== "undefined" && document.visibilityState === "hidden") {}

  /**
   * The answer for a path: a recent reading, the request already on its way, or a new request.
   *
   * @param path - The request path.
   * @param load - Makes the request (called at most once per answer).
   * @returns The parsed answer (a copy: a caller may change it).
   */
  async get<T>(path: string, load: () => Promise<T>): Promise<T> {
    const ttl = reuseMs(path, this.hidden());
    const old = this.saved.get(path);
    if (ttl > 0 && old && this.now() - old.at < ttl) return structuredClone(old.value) as T;
    const fly = this.flying.get(path);
    if (fly) return structuredClone(await fly) as T;
    const gen = this.gen;
    const p = load();
    this.flying.set(path, p);
    try {
      const value = await p;
      if (ttl > 0 && gen === this.gen) this.save(path, value);
      return value;
    } finally {
      if (this.flying.get(path) === p) this.flying.delete(path);
    }
  }

  /**
   * Keeps a reading, newest last; past {@link MAX_SAVED} the oldest go (a search typed letter by letter or a journal
   * day by day made a new path each time, and the readings stayed for the whole session).
   */
  private save(path: string, value: unknown): void {
    this.saved.delete(path);
    this.saved.set(path, { at: this.now(), value: structuredClone(value) });
    for (const old of this.saved.keys()) {
      if (this.saved.size <= MAX_SAVED) break;
      this.saved.delete(old);
    }
  }

  /** How many readings are kept (tests). */
  get savedCount(): number {
    return this.saved.size;
  }

  /** Forgets every reading (after a change, so the next read is fresh). */
  clear(): void {
    this.saved.clear();
    this.flying.clear();
    this.gen++;
  }

  /** How many requests are on their way (tests). */
  get inFlight(): number {
    return this.flying.size;
  }
}

/** The interface's one cache (api.ts). */
export const getCache = new GetCache();
