/**
 * Songe night trial (WORK_LIST 12, RESEARCH_LOG 2026-12-18). Songe (github.com/sous-labs/songe, Apache-2.0) is an
 * OpenAI-compatible proxy between an agent and a local model server (llama.cpp). It records use, turns corrections,
 * preferences and tool errors into lessons, trains a LoRA by self-distillation when idle ("Deep Dream") and serves it
 * only if it beats the current version; a rollback returns to the previous one.
 *
 * KesherAI treats it as an optional side tool: never a core dependency, installed pinned with `uv tool install`.
 * This file is the policy only (no process is started here), so it runs in tests without Songe:
 * - the proxy and the recording may run any time;
 * - Deep Dream only inside the night window (default 23:00–08:00), never while a game runs;
 * - at the end of the window (08:00) everything stops, the proxy too;
 * - frontier distillation is off; if it is turned on later, only through a Codex login with a nightly budget,
 *   never through Claude Code.
 */

/**
 * The Songe version the trial is pinned to. Empty until the trial night: it is written in after the version is
 * checked on PyPI (no network in self-work), and raised only after a new trial night.
 */
export const SONGE_VERSION: string = "";

/** Settings of the trial (config `songe`). */
export interface SongeSettings {
  /** The trial is on (off by default). */
  enabled: boolean;
  /** The proxy's port on this computer (agents talk to it instead of llama.cpp). */
  port: number;
  /** The model the trial runs on (the local quick-ask model). */
  model: string;
  /** Start of the training window, "HH:MM". */
  nightFrom: string;
  /** End of the training window, "HH:MM"; at this time everything stops. */
  nightTo: string;
  /** Frontier distillation: "off", or "codex" with a nightly budget in US dollars. */
  frontier: "off" | "codex";
  /** Nightly budget for frontier distillation (dollars); 0 keeps it off even when `frontier` is "codex". */
  frontierBudget: number;
}

export const SONGE_DEFAULTS: SongeSettings = {
  enabled: false,
  port: 8391,
  model: "Qwen3.5-9B",
  nightFrom: "23:00",
  nightTo: "08:00",
  frontier: "off",
  frontierBudget: 0,
};

/** What the computer is doing now, for {@link songePlan}. */
export interface SongeState {
  /** A game runs (the GPU guard's game hold). */
  gameRunning: boolean;
  /** A chat or self-work is using the local model right now. */
  busy: boolean;
}

/** What may run now. `reason` says why the training waits (empty when it may run). */
export interface SongePlan {
  proxy: boolean;
  deepDream: boolean;
  reason: string;
}

/** Minutes since midnight of "HH:MM", or undefined when it is not a valid time. */
export function minutesOf(hhmm: string): number | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return undefined;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return undefined;
  return h * 60 + min;
}

/**
 * Whether `now` is inside the window from `from` to `to` (local time). A window that crosses midnight
 * (23:00–08:00) is handled; the end is not inside. An invalid or empty window is never inside.
 */
export function inWindow(now: Date, from: string, to: string): boolean {
  const a = minutesOf(from);
  const b = minutesOf(to);
  if (a === undefined || b === undefined || a === b) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  return a < b ? t >= a && t < b : t >= a || t < b;
}

/**
 * Whether the proxy may run and whether Deep Dream may train now.
 * @param s - The trial's settings.
 * @param state - Game and use state of this computer.
 * @param now - The time to judge (local).
 */
export function songePlan(s: SongeSettings, state: SongeState, now: Date = new Date()): SongePlan {
  if (!s.enabled) return { proxy: false, deepDream: false, reason: "off" };
  const end = minutesOf(s.nightTo);
  const t = now.getHours() * 60 + now.getMinutes();
  // At the end of the window everything stops (the proxy too) for a few minutes, so a training that was
  // still running cannot keep the card; the proxy comes back after that.
  if (end !== undefined && t >= end && t < end + 5) return { proxy: false, deepDream: false, reason: "window ended" };
  if (!inWindow(now, s.nightFrom, s.nightTo)) return { proxy: true, deepDream: false, reason: "outside the night window" };
  if (state.gameRunning) return { proxy: true, deepDream: false, reason: "a game runs" };
  if (state.busy) return { proxy: true, deepDream: false, reason: "the model is in use" };
  return { proxy: true, deepDream: true, reason: "" };
}

/** Whether frontier distillation is allowed by these settings (Codex only, with a budget; never Claude Code). */
export function frontierAllowed(s: SongeSettings): boolean {
  return s.frontier === "codex" && s.frontierBudget > 0;
}

/** The pinned install command (a side tool; KesherAI never installs it without the user's yes). */
export function installCommand(version = SONGE_VERSION): string[] {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Songe version not pinned yet");
  return ["uv", "tool", "install", `songe==${version}`];
}

/** Reads settings from the config value, with the defaults for anything missing or wrong. */
export function readSongeSettings(raw: unknown): SongeSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof SongeSettings, unknown>>;
  const time = (v: unknown, d: string) => (typeof v === "string" && minutesOf(v) !== undefined ? v : d);
  const port = typeof r.port === "number" && Number.isInteger(r.port) && r.port > 1024 && r.port < 65536 ? r.port : SONGE_DEFAULTS.port;
  const budget = typeof r.frontierBudget === "number" && r.frontierBudget >= 0 && r.frontierBudget <= 20 ? r.frontierBudget : 0;
  return {
    enabled: r.enabled === true,
    port,
    model: typeof r.model === "string" && r.model.trim() ? r.model.trim().slice(0, 120) : SONGE_DEFAULTS.model,
    nightFrom: time(r.nightFrom, SONGE_DEFAULTS.nightFrom),
    nightTo: time(r.nightTo, SONGE_DEFAULTS.nightTo),
    frontier: r.frontier === "codex" ? "codex" : "off",
    frontierBudget: budget,
  };
}
