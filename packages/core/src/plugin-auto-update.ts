/**
 * Auto-update of Claude Code plugins that came from a marketplace. When the owner turns it on
 * (`claudePlugins.autoUpdate`, off by default), one in-process timer (created here, not a scheduled task of the
 * computer) re-reads each marketplace and updates the plugins it lists with a newer version. A pinned plugin, a folder
 * and a plugin from a plain git address are left alone. Safety does not depend on this timer: a changed hook or MCP
 * server needs the user's approval again (plugin store hashes), so an update never runs new programs by itself.
 */
import type { ClaudePluginStore } from "./claude-plugin-store.js";

/** The part of the store the updater uses (tests give a fake). */
export type UpdaterStore = Pick<ClaudePluginStore, "marketplaces" | "refreshMarketplace" | "update">;

/** What one pass did. Reasons are short and never hold secrets. */
export interface AutoUpdateResult {
  /** When the pass ended (ms since 1970). */
  at: number;
  /** Marketplaces re-read. */
  refreshed: string[];
  /** Plugins updated to a newer version. */
  updated: string[];
  /** What failed: the marketplace or plugin and why. */
  failed: Array<{ name: string; reason: string }>;
}

/** Shortest and longest wait between passes, in hours. */
export const AUTO_UPDATE_MIN_HOURS = 1;
export const AUTO_UPDATE_MAX_HOURS = 24 * 30;

/**
 * Keeps the interval in range.
 *
 * @param hours - What the setting says (anything else than a number gives one day).
 * @returns Whole hours between {@link AUTO_UPDATE_MIN_HOURS} and {@link AUTO_UPDATE_MAX_HOURS}.
 */
export function clampHours(hours: unknown): number {
  const n = typeof hours === "number" && Number.isFinite(hours) ? Math.round(hours) : 24;
  return Math.min(Math.max(n, AUTO_UPDATE_MIN_HOURS), AUTO_UPDATE_MAX_HOURS);
}

/**
 * One pass: re-read every marketplace, then update the installed plugins it lists with a newer version. A failure in
 * one marketplace or plugin is recorded and the rest go on.
 *
 * @param store - The plugin store.
 * @param now - The clock (ms).
 */
export async function runAutoUpdate(store: UpdaterStore, now: () => number = Date.now): Promise<AutoUpdateResult> {
  const result: AutoUpdateResult = { at: 0, refreshed: [], updated: [], failed: [] };
  const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
  for (const m of await store.marketplaces().catch(() => [])) {
    try {
      await store.refreshMarketplace(m.name);
      result.refreshed.push(m.name);
    } catch (e) {
      result.failed.push({ name: m.name, reason: why(e) });
    }
  }
  const seen = new Set<string>();
  for (const m of await store.marketplaces().catch(() => [])) {
    for (const p of m.plugins) {
      if (!p.installed || !p.update || seen.has(p.name)) continue;
      seen.add(p.name);
      try {
        // `update` returns undefined for a pinned plugin or a folder: nothing changes then.
        if (await store.update(p.name)) result.updated.push(p.name);
      } catch (e) {
        result.failed.push({ name: p.name, reason: why(e) });
      }
    }
  }
  result.at = now();
  return result;
}

/** Runs {@link runAutoUpdate} on a timer while the setting is on. */
export class PluginAutoUpdater {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private last?: AutoUpdateResult;

  /**
   * @param store - The plugin store.
   * @param settings - Reads the setting each time (so a change applies at once).
   * @param now - The clock (ms).
   */
  constructor(
    private readonly store: UpdaterStore,
    private readonly settings: () => { autoUpdate: boolean; autoUpdateHours: number },
    private readonly now: () => number = Date.now,
  ) {}

  /** @returns The last pass, if one ran since the app started. */
  lastResult(): AutoUpdateResult | undefined {
    return this.last;
  }

  /**
   * Runs one pass now (the "Check now" button, and each timer tick). A pass already running is not doubled.
   *
   * @returns The pass, or undefined when one is already running.
   */
  async runNow(): Promise<AutoUpdateResult | undefined> {
    if (this.running) return undefined;
    this.running = true;
    try {
      this.last = await runAutoUpdate(this.store, this.now);
      return this.last;
    } finally {
      this.running = false;
    }
  }

  /**
   * Starts the one timer (a second call does nothing). It ticks every hour; a pass runs only when the setting is on
   * and the chosen interval has passed since the last one. The timer never keeps the app alive.
   */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      const s = this.settings();
      if (!s.autoUpdate) return;
      const due = !this.last || this.now() - this.last.at >= clampHours(s.autoUpdateHours) * 3_600_000;
      if (due) void this.runNow().catch(() => undefined);
    }, 3_600_000);
    this.timer.unref?.();
  }

  /** Stops the timer. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
