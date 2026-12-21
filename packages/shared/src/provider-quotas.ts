/**
 * What is left of every provider the PC's agents use, as one small snapshot for the hub page's Quotas section
 * (Roee, 27.11: "info on the usage of every option", "in the hub too I want info on quotas").
 *
 * {@link buildProviderQuotas} turns what the PC already knows (the task inbox's state, the free cloud helpers' state,
 * the local engine) into rows of names, numbers and times only: no keys, no paths, no prompts, no error texts.
 * {@link cleanProviderQuotas} is the strict reader the hub page uses on what arrives (lengths and numbers capped).
 * Nothing is guessed: a value the PC does not know is left out, and the page shows "unknown".
 *
 * Pure (no I/O), so it runs on the PC, in the hub page and in tests alike.
 */
import type { ClaudeState } from "./claude-code.js";
import type { CodexState } from "./codex.js";
import type { AntigravityQuota, FreeProviderState, GeminiChatState, GeminiCodeState, InboxExecutor, OpencodeState, RelayReport } from "./task-inbox.js";
import { countMovesToday, EXECUTOR_NAMES, type MoveLogEntry } from "./quota-failover.js";

/** Which family a row belongs to: picks its icon on the page (the same as the Tasks tab's agent chips). */
export type QuotaKind = "antigravity" | "ghostcli" | "opencode" | "gemini" | "gemini-code" | "gemini-chat" | "free" | "local" | "claude" | "codex" | "batch";

/** A row's overall state: room left, under a fifth left, used up (or blocked), switched off / not set up, or unknown. */
export type QuotaState = "ok" | "low" | "out" | "off" | "unknown";

/** One bar of a row: a share left (0..1) or a count against a limit, and when it fills again. */
export interface QuotaBar {
  /** What the bar measures: a model group ("Gemini Pro"), or a window (`5h`, `week`, `day`). */
  label: string;
  /** Share left, 0..1, when the provider reports a share. */
  left?: number;
  /** Used so far in the window, when counted. */
  used?: number;
  /** The window's limit, when known. */
  limit?: number;
  /** When it fills again (ms since epoch), when known. */
  resetAt?: number;
  /** Share of the window used per hour lately (0..1), when the use is clear ({@link BurnTracker}). */
  pace?: number;
  /** When the bar would hit zero at that pace (ms since epoch). */
  outAt?: number;
}

/** Counts of agent runs (GhostCLI's trial report). */
export interface QuotaCounts {
  runs: number;
  done?: number;
  partial?: number;
  failed?: number;
  rateLimited?: number;
}

/** One user of the Claude plan on this PC: a name (never a path), what it used in 7 days and its share. */
export interface QuotaSource {
  /** `tasks` (the inbox's runs), `remote` (Remote Control), `bootkeh` (sims), `chat` (the lead and work chats, other terminals). */
  kind: "tasks" | "remote" | "bootkeh" | "chat";
  /** The project's folder name (one line). */
  label: string;
  tokens: number;
  cacheRead: number;
  share: number;
}

/** One provider as the Quotas section shows it. */
export interface ProviderQuota {
  /** Stable id: `antigravity`, `ghostcli`, `opencode`, `gemini`, `local`, `claude`, `inbox-<id>`, `cloud-<id>`. */
  id: string;
  kind: QuotaKind;
  /** `tasks`: used by the task inbox's agents; `chat`: the free cloud helpers of chats. */
  group: "tasks" | "chat";
  name: string;
  state: QuotaState;
  bars: QuotaBar[];
  /** Runs today (UTC day, as the PC counts its days). */
  today?: QuotaCounts;
  /** Tokens (input + output) the provider reported today; absent when it reports none. */
  tokensToday?: number;
  /** Cache reads the provider reported today (Claude only; `tokensToday` leaves them out, r-20261220-72). */
  cacheReadToday?: number;
  /**
   * The last 7 days over every Claude Code user on this PC, read from Claude Code's own session files (Claude only,
   * r-20261220-72): `tokens` = input + output + cache writes, `cacheRead` apart, as `tokensToday` counts them.
   */
  week?: { tokens: number; cacheRead: number };
  /** Who used that week, largest first (at most {@link QUOTA_LIMITS}.sources); `share` is 0..1 of tokens + cache reads. */
  sources?: QuotaSource[];
  /** Runs in the whole report, and since when (ms). */
  total?: QuotaCounts & { since?: number };
  /** Average minutes of a finished run. */
  avgMinutes?: number;
  /**
   * GhostCLI per task, not per attempt (11.12): done = some model finished it; stopped = KesherAI or you stopped it;
   * server = only the server's "did not complete"; limited = only "too many requests"; successPct = done ÷ (done +
   * failed); successPctAll = done ÷ (done + failed + server + limited): GhostCLI's success, only failures on its side
   * (Roee, 14.12: KesherAI's stops, guards, bugs and retries do not count).
   */
  byTask?: { tasks: number; done: number; failed: number; stopped: number; server: number; limited: number; successPct?: number; successPctAll?: number };
  /** The same per task for today (UTC day); successPct = GhostCLI's side only, as `byTask.successPctAll`. */
  todayByTask?: { tasks: number; done: number; failed: number; stopped: number; server: number; limited: number; successPct?: number };
  /** The last small "are you there" check. */
  health?: { ok: boolean; model: string; ms: number; at: number };
  /** Nothing starts before this (a 429, a used-up plan). */
  until?: number;
  /** The last "too many requests" answer. */
  lastRateLimitAt?: number;
  /** The model in use (the local engine's file name, without its folder). */
  model?: string;
  /** When the numbers were read (ms); absent: not known. */
  readAt?: number;
  /** Why an `off` row is off, when it is one the page can name (Claude Code: not installed, not signed in, an API key). */
  offWhy?: QuotaOffWhy;
  /** Where its waiting work went while it was out of quota (the quota failover): each executor's name and how many tasks. */
  movedTo?: Array<{ name: string; tasks: number }>;
  /** Tasks the quota failover moved away from this provider today (UTC day); absent: none. */
  movedAwayToday?: number;
  /** Tasks the quota failover moved to this provider today (UTC day); absent: none. */
  takenOverToday?: number;
  /** The Batch API row (core batch-runner.ts): tokens answered through batches so far. */
  batchTokens?: number;
  /** The Batch API row: the estimated saving so far in USD (those tokens at the normal price minus the batch price, about 50%). */
  batchSavedUsd?: number;
}

/** Why a row is off. */
export type QuotaOffWhy = "not-installed" | "signed-out" | "api-key";

/** What {@link buildProviderQuotas} reads: the inbox state's quota fields and the free cloud helpers' state. */
export interface ProviderQuotaInput {
  /** The clock (ms). */
  now: number;
  /** The task inbox (InboxState's fields), when the PC has one. */
  inbox?: {
    agQuota?: AntigravityQuota;
    relay?: RelayReport;
    opencode?: OpencodeState;
    /** OpenCode Go's daily task cap (InboxSettings.opencode.dailyCap). */
    opencodeDailyCap?: number;
    /** Gemini code (the free key as a code executor): its count and cooldown, and its daily cap. */
    geminiCode?: GeminiCodeState;
    geminiCodeDailyCap?: number;
    /** Gemini chat (a chat agent of the Gemini connector doing small code tasks): today's diffs and its daily cap. */
    geminiChat?: GeminiChatState;
    geminiChatDailyCap?: number;
    claude?: ClaudeState;
    /** Codex (ChatGPT Plus, trial 14.12): its state and trial report, whether it is on, and its daily cap. */
    codex?: CodexState;
    codexEnabled?: boolean;
    codexDailyCap?: number;
    free?: FreeProviderState[];
    /** Antigravity's plan ran out (InboxState.quota): back after `until`. */
    quota?: { until: number };
    /** Tasks the quota failover moved that have not ended: from which executor to which. */
    moves?: Array<{ from: Exclude<InboxExecutor, "auto">; to: Exclude<InboxExecutor, "auto"> }>;
    /** Every quota move with its time: the daily "moved away / taken over" counters read it. */
    moveLog?: MoveLogEntry[];
    /** Usage limits remembered until their reset (limit-fallback.ts): that provider's row is `out` with `until`. */
    limits?: Array<{ provider: string; until: number }>;
    /** The Batch API (InboxState.batch), when it is on or was used. */
    batch?: { open: number; tasks: number; batchTokens: number; batchSavedUsd: number };
  };
  /** The free cloud helpers of chats (`/api/free-cloud`'s providers). */
  freeCloud?: Array<{ id: string; name?: string; configured: boolean; enabled: boolean; state: string; until?: number; day: { used: number; limit: number }; tokensToday?: number; lastOkAt?: number }>;
  /** Claude Code's session files over 7 days (claude-sessions-usage.ts), read on demand; absent: not read. */
  claudeWeek?: { week: { tokens: number; cacheRead: number }; sources: QuotaSource[] };
  /** The built-in engine: loaded or not, and its model file (a path is cut to the file name). */
  local?: { loaded: boolean; model?: string };
}

/** Limits of the snapshot (the cleaner enforces them on what arrives). */
export const QUOTA_LIMITS = { items: 24, bars: 8, nameChars: 60, labelChars: 40, moves: 6, sources: 8 } as const;

/** A share under this counts as low. */
const LOW = 0.2;
const DAY_MS = 86_400_000;

/** The next UTC midnight after `now`: when the PC's day counters (task inbox, free helpers) start again. */
export const nextUtcDay = (now: number): number => (Math.floor(now / DAY_MS) + 1) * DAY_MS;

/**
 * Antigravity's quota group of a model (models of one group share one allowance): Claude and GPT-OSS models share a
 * pool, Gemini Flash has its own, the other Gemini models theirs.
 *
 * @param name - The model's name as Antigravity reports it.
 * @returns The group's label.
 */
export function antigravityGroup(name: string): string {
  if (/claude|gpt|opus|sonnet/i.test(name)) return "Claude / GPT";
  if (/flash/i.test(name)) return "Gemini Flash";
  if (/gemini/i.test(name)) return "Gemini Pro";
  return name.slice(0, QUOTA_LIMITS.labelChars);
}

/** A row's state from its bars: out when every bar is used up, low when one is under {@link LOW}. */
function stateOf(bars: QuotaBar[]): QuotaState {
  const shares = bars.map(shareLeft).filter((x): x is number => x !== undefined);
  if (!shares.length) return "unknown";
  if (shares.every((s) => s <= 0)) return "out";
  return shares.some((s) => s < LOW) ? "low" : "ok";
}

/**
 * The share left of a bar: its own share, or 1 - used/limit when counted against a limit.
 *
 * @param b - The bar.
 * @returns 0..1, or undefined when it is not known.
 */
export function shareLeft(b: QuotaBar): number | undefined {
  if (b.left !== undefined) return b.left;
  if (b.used !== undefined && b.limit) return Math.max(0, 1 - b.used / b.limit);
  return undefined;
}

/** The file name of a model, without its folder or `.gguf` (never a path). */
const fileName = (s: string): string => (s.split(/[\\/]/).pop() ?? "").replace(/\.gguf$/i, "").slice(0, QUOTA_LIMITS.nameChars);

/**
 * Builds the Quotas snapshot from what the PC knows. The task agents come first (always listed, "unknown" when there
 * is no reading), then each connected free service of the inbox, then each set-up free cloud helper of chats.
 *
 * @param input - The inbox and free cloud state, and the clock.
 * @returns The rows (names, numbers and times only).
 */
export function buildProviderQuotas(input: ProviderQuotaInput): ProviderQuota[] {
  const { now, inbox = {} } = input;
  const out: ProviderQuota[] = [];
  const later = (t: number | undefined) => (t !== undefined && t > now ? t : undefined);

  // Antigravity: one bar per model group (the lowest share of the group, the earliest reset).
  const ag = inbox.agQuota;
  const groups = new Map<string, QuotaBar>();
  for (const m of ag?.models ?? []) {
    const label = antigravityGroup(m.name);
    const g = groups.get(label);
    const left = Math.max(0, Math.min(1, m.left));
    const resetAt = later(m.resetAt);
    if (!g) groups.set(label, { label, left, ...(resetAt ? { resetAt } : {}) });
    else {
      g.left = Math.min(g.left ?? 1, left);
      if (resetAt && (!g.resetAt || resetAt < g.resetAt)) g.resetAt = resetAt;
    }
  }
  const agBars = [...groups.values()];
  const agUntil = later(inbox.quota?.until);
  out.push({ id: "antigravity", kind: "antigravity", group: "tasks", name: "Antigravity", state: agUntil ? "out" : stateOf(agBars), bars: agBars, ...(agUntil ? { until: agUntil } : {}), ...(ag ? { readAt: ag.at } : {}) });

  // GhostCLI: no quota is published; its health check and its run counts say whether "unlimited" holds.
  const r = inbox.relay;
  if (r) {
    const dayStart = nextUtcDay(now) - DAY_MS;
    const todays = r.recent.filter((x) => x.at >= dayStart && x.status !== "probe-ok" && x.status !== "probe-failed");
    const count = (s: string) => todays.filter((x) => x.status === s).length;
    const h = r.health;
    const limitedRecently = r.lastRateLimitAt !== undefined && now - r.lastRateLimitAt < 60 * 60_000;
    out.push({
      id: "ghostcli",
      kind: "ghostcli",
      group: "tasks",
      name: "GhostCLI",
      state: h && !h.ok ? "low" : limitedRecently ? "low" : h || r.runs ? "ok" : "unknown",
      bars: [],
      // The whole day from the report (14.12: `recent` holds only the last 20 attempts, so the day read "20 runs"), with
      // only failures on GhostCLI's side counted; the last 20 are the fallback for an older report.
      today: r.today ? { runs: r.today.runs, done: r.today.done, partial: r.today.partial, failed: r.today.failed, rateLimited: r.today.rateLimited } : { runs: todays.length, done: count("done"), partial: count("partial"), failed: todays.filter((x) => x.status === "failed" && (!x.why || x.why === "server")).length, rateLimited: count("rate-limited") },
      ...(r.today?.byTask.tasks ? { todayByTask: { tasks: r.today.byTask.tasks, done: r.today.byTask.done, failed: r.today.byTask.failed, stopped: r.today.byTask.stopped, server: r.today.byTask.server, limited: r.today.byTask.limited, ...(r.today.successPct !== undefined ? { successPct: r.today.successPct } : {}) } } : {}),
      total: { runs: r.runs, done: r.done, partial: r.partial, failed: r.failed, rateLimited: r.rateLimited, ...(r.since ? { since: r.since } : {}) },
      ...(r.avgMinutes !== undefined ? { avgMinutes: r.avgMinutes } : {}),
      ...(r.byTask?.tasks ? { byTask: { tasks: r.byTask.tasks, done: r.byTask.done, failed: r.byTask.failed, stopped: r.byTask.stopped, server: r.byTask.server ?? 0, limited: r.byTask.limited, ...(r.taskSuccessPct !== undefined ? { successPct: r.taskSuccessPct } : {}), ...(r.taskSuccessPctAll !== undefined ? { successPctAll: r.taskSuccessPctAll } : {}) } } : {}),
      ...(h ? { health: { ok: h.ok, model: h.model.slice(0, QUOTA_LIMITS.nameChars), ms: h.ms, at: h.at } } : {}),
      ...(r.lastRateLimitAt ? { lastRateLimitAt: r.lastRateLimitAt } : {}),
      ...(r.recent[0] ? { readAt: Math.max(r.recent[0].at, h?.at ?? 0) } : h ? { readAt: h.at } : {}),
    });
  } else out.push({ id: "ghostcli", kind: "ghostcli", group: "tasks", name: "GhostCLI", state: "unknown", bars: [] });

  // OpenCode Go: today's tasks against the daily cap; blocked after a 429 or a used-up plan. The monthly share is not reported.
  const oc = inbox.opencode;
  if (oc) {
    const cap = inbox.opencodeDailyCap;
    const until = later(oc.until);
    const bar: QuotaBar = { label: "day", used: oc.used, ...(cap ? { limit: cap } : {}), ...(cap && oc.used >= cap ? { resetAt: nextUtcDay(now) } : {}) };
    out.push({ id: "opencode", kind: "opencode", group: "tasks", name: "OpenCode Go", state: !oc.ready ? "off" : until ? "out" : stateOf([bar]), bars: [bar], ...(until ? { until } : {}), readAt: now });
  } else out.push({ id: "opencode", kind: "opencode", group: "tasks", name: "OpenCode Go", state: "unknown", bars: [] });

  // Gemini code: today's tasks against its cap; blocked after a 429 or a quota error on the free key.
  const gcode = inbox.geminiCode;
  if (gcode) {
    const cap = inbox.geminiCodeDailyCap;
    const until = later(gcode.until);
    const bar: QuotaBar = { label: "day", used: gcode.used, ...(cap ? { limit: cap } : {}), ...(cap && gcode.used >= cap ? { resetAt: nextUtcDay(now) } : {}) };
    out.push({ id: "gemini-code", kind: "gemini-code", group: "tasks", name: EXECUTOR_NAMES["gemini-code"], state: !gcode.ready ? "off" : until ? "out" : stateOf([bar]), bars: [bar], ...(until ? { until } : {}), readAt: now });
  }

  // Gemini chat: today's diffs against its cap (the agent runs in a Gemini chat, so no key and no cooldown here).
  const gchat = inbox.geminiChat;
  if (gchat) {
    const cap = inbox.geminiChatDailyCap;
    const bar: QuotaBar = { label: "day", used: gchat.used, ...(cap ? { limit: cap } : {}), ...(cap && gchat.used >= cap ? { resetAt: nextUtcDay(now) } : {}) };
    out.push({ id: "gemini-chat", kind: "gemini-chat", group: "tasks", name: EXECUTOR_NAMES["gemini-chat"], state: stateOf([bar]), bars: [bar], readAt: now });
  }

  // The inbox's free services (Gemini's free key first): today's requests against the day's limit when it is known.
  const free = inbox.free ?? [];
  const gemini = free.find((f) => f.id === "gemini");
  for (const f of gemini ? [gemini, ...free.filter((x) => x !== gemini)] : free) {
    const until = later(f.until);
    const bar: QuotaBar = { label: "day", used: f.used, ...(f.limit ? { limit: f.limit } : {}), ...((f.limit && f.used >= f.limit) || until ? { resetAt: until ?? nextUtcDay(now) } : {}) };
    const isGemini = f.id === "gemini";
    out.push({ id: isGemini ? "gemini" : `inbox-${f.id}`.slice(0, 64), kind: isGemini ? "gemini" : "free", group: "tasks", name: f.name.slice(0, QUOTA_LIMITS.nameChars), state: until ? "out" : f.limit ? stateOf([bar]) : "ok", bars: [bar], ...(until ? { until } : {}), readAt: now });
  }
  if (!gemini) out.push({ id: "gemini", kind: "gemini", group: "tasks", name: "Gemini", state: "unknown", bars: [] });

  // Claude (the subscription, through Claude Code): its 5-hour and weekly windows, as Claude Code last reported them
  // (claude-usage.ts reads them every 30 minutes). Listed off, with why, when it is not installed or not signed in.
  const c = inbox.claude;
  const CLAUDE = "Claude (subscription)";
  if (c && !c.installed) out.push({ id: "claude", kind: "claude", group: "tasks", name: CLAUDE, state: "off", bars: [], offWhy: "not-installed" });
  else if (c && (c.loggedIn === false || c.account === "none")) out.push({ id: "claude", kind: "claude", group: "tasks", name: CLAUDE, state: "off", bars: [], offWhy: "signed-out" });
  else if (c) {
    const bars: QuotaBar[] = [];
    const q = c.quota;
    if (q?.fiveHour) bars.push({ label: "5h", left: Math.max(0, Math.min(1, 1 - q.fiveHour.usedPercentage / 100)), resetAt: q.fiveHour.resetsAt });
    if (q?.sevenDay) bars.push({ label: "week", left: Math.max(0, Math.min(1, 1 - q.sevenDay.usedPercentage / 100)), resetAt: q.sevenDay.resetsAt });
    const until = later(c.blocked?.until);
    const apiKey = c.account === "api-key";
    out.push({ id: "claude", kind: "claude", group: "tasks", name: CLAUDE, state: apiKey ? "off" : until ? "out" : stateOf(bars), bars, today: { runs: c.used }, ...(c.tokensToday ? { tokensToday: c.tokensToday } : {}), ...(c.cacheReadToday ? { cacheReadToday: c.cacheReadToday } : {}), ...(input.claudeWeek ? { week: input.claudeWeek.week, ...(input.claudeWeek.sources.length ? { sources: input.claudeWeek.sources.slice(0, QUOTA_LIMITS.sources) } : {}) } : {}), ...(until ? { until } : {}), ...(q ? { readAt: q.at } : {}), ...(apiKey ? { offWhy: "api-key" as const } : {}) });
  } else out.push({ id: "claude", kind: "claude", group: "tasks", name: CLAUDE, state: "unknown", bars: [] });

  // Codex (the ChatGPT Plus trial, 14.12): today's tasks against its cap, its limit, and its success per task with only
  // failures on Codex's side counted (as GhostCLI's). Listed only when the PC has Codex support.
  const cx = inbox.codex;
  if (cx) out.push(codexRow(cx, inbox.codexEnabled === true, inbox.codexDailyCap, now));

  // The local model: no quota, only whether it is loaded now.
  const l = input.local;
  if (l) {
    const model = l.loaded && l.model ? fileName(l.model) : "";
    out.push({ id: "local", kind: "local", group: "tasks", name: "Local model", state: l.loaded ? "ok" : "off", bars: [], ...(model ? { model } : {}), readAt: now });
  } else out.push({ id: "local", kind: "local", group: "tasks", name: "Local model", state: "unknown", bars: [] });

  // The Batch API (r-20261205-236): no quota, plain counters of what went through batches and the saving.
  const bt = inbox.batch;
  if (bt) out.push({ id: "batch-api", kind: "batch", group: "tasks", name: "Batch API", state: "ok", bars: [], batchTokens: bt.batchTokens, batchSavedUsd: bt.batchSavedUsd, readAt: now });

  // The free cloud helpers of chats that have a key: today's requests against the day's limit.
  for (const p of input.freeCloud ?? []) {
    if (!p.configured) continue;
    const until = later(p.until);
    const bar: QuotaBar = { label: "day", used: p.day.used, ...(p.day.limit ? { limit: p.day.limit } : {}), ...(until ? { resetAt: until } : p.day.limit && p.day.used >= p.day.limit ? { resetAt: nextUtcDay(now) } : {}) };
    out.push({ id: `cloud-${p.id}`.slice(0, 64), kind: "free", group: "chat", name: (p.name ?? p.id).slice(0, QUOTA_LIMITS.nameChars), state: !p.enabled || p.state === "off" ? "off" : until ? "out" : p.day.limit ? stateOf([bar]) : "ok", bars: [bar], ...(p.tokensToday ? { tokensToday: p.tokensToday } : {}), ...(until ? { until } : {}), readAt: now });
  }
  // A usage limit seen mid-run keeps its provider out until the reset, whatever its counters say.
  for (const l of inbox.limits ?? []) {
    const row = out.find((r) => r.id === l.provider && r.group === "tasks");
    const until = later(l.until);
    if (row && until && row.state !== "off") Object.assign(row, { state: "out" as QuotaState, until: Math.max(until, row.until ?? 0) });
  }
  // Where the work of each task agent went while it was out (the row ids are the executors' ids).
  for (const row of out) {
    const to = new Map<string, number>();
    for (const m of inbox.moves ?? []) if (m.from === row.id && row.group === "tasks") to.set(EXECUTOR_NAMES[m.to], (to.get(EXECUTOR_NAMES[m.to]) ?? 0) + 1);
    if (to.size) row.movedTo = [...to].map(([name, tasks]) => ({ name, tasks })).slice(0, QUOTA_LIMITS.moves);
  }
  // The daily counters: moves of today's UTC day, per task provider.
  const today = countMovesToday(inbox.moveLog, now);
  for (const row of out) {
    if (row.group !== "tasks") continue;
    const away = today.away.get(row.id);
    const taken = today.taken.get(row.id);
    if (away) row.movedAwayToday = away;
    if (taken) row.takenOverToday = taken;
  }
  return out.slice(0, QUOTA_LIMITS.items);
}

/**
 * Codex's Quotas row: off with why (not installed, signed out, an API key, or turned off), else today's tasks against the
 * cap, out until a limit's end, and the trial report per task (only failures on Codex's side count).
 *
 * @param cx - Codex's state.
 * @param enabled - Settings › Task inbox › Codex is on.
 * @param cap - Its daily cap.
 * @param now - The clock (ms).
 */
function codexRow(cx: CodexState, enabled: boolean, cap: number | undefined, now: number): ProviderQuota {
  const base = { id: "codex", kind: "codex" as const, group: "tasks" as const, name: EXECUTOR_NAMES.codex };
  const r = cx.report;
  const until = cx.until !== undefined && cx.until > now ? cx.until : undefined;
  const bar: QuotaBar = { label: "day", used: cx.used, ...(cap ? { limit: cap } : {}), ...(cap && cx.used >= cap ? { resetAt: nextUtcDay(now) } : {}) };
  const offWhy: QuotaOffWhy | undefined = !cx.installed ? "not-installed" : cx.loggedIn === false || cx.account === "none" ? "signed-out" : cx.account === "api-key" ? "api-key" : undefined;
  const d = r?.today;
  return {
    ...base,
    state: offWhy || !enabled ? "off" : until ? "out" : stateOf([bar]),
    bars: cx.installed ? [bar] : [],
    ...(offWhy ? { offWhy } : {}),
    ...(d ? { today: { runs: d.runs, done: d.done, partial: d.partial, failed: d.failed, rateLimited: d.rateLimited } } : { today: { runs: cx.used } }),
    ...(d?.byTask.tasks ? { todayByTask: { tasks: d.byTask.tasks, done: d.byTask.done, failed: d.byTask.failed, stopped: d.byTask.stopped, server: d.byTask.server, limited: d.byTask.limited, ...(d.successPct !== undefined ? { successPct: d.successPct } : {}) } } : {}),
    ...(r?.byTask?.tasks ? { byTask: { tasks: r.byTask.tasks, done: r.byTask.done, failed: r.byTask.failed, stopped: r.byTask.stopped, server: r.byTask.server ?? 0, limited: r.byTask.limited, ...(r.taskSuccessPct !== undefined ? { successPct: r.taskSuccessPct } : {}), ...(r.taskSuccessPctAll !== undefined ? { successPctAll: r.taskSuccessPctAll } : {}) } } : {}),
    ...(r?.runs ? { total: { runs: r.runs, done: r.done, partial: r.partial, failed: r.failed, rateLimited: r.rateLimited, ...(r.since ? { since: r.since } : {}) } } : {}),
    ...(r?.avgMinutes !== undefined ? { avgMinutes: r.avgMinutes } : {}),
    ...(cx.tokensToday ? { tokensToday: cx.tokensToday } : {}),
    ...(until ? { until } : {}),
    readAt: cx.checkedAt ?? now,
  };
}

const KINDS: readonly QuotaKind[] = ["antigravity", "ghostcli", "opencode", "gemini", "gemini-code", "gemini-chat", "free", "local", "claude", "codex", "batch"];
const STATES: readonly QuotaState[] = ["ok", "low", "out", "off", "unknown"];
const OFF_WHY: readonly QuotaOffWhy[] = ["not-installed", "signed-out", "api-key"];
const ID = /^[\w-]{1,64}$/;
/** A whole number of at least 0, below 2^53; anything else is undefined. */
const n0 = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? Math.floor(v) : undefined);
/** A text on one line, trimmed and cut. */
const line = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const opt = <T>(k: string, v: T | undefined) => (v !== undefined ? { [k]: v } : {});

function cleanCounts(x: unknown): QuotaCounts | undefined {
  if (!x || typeof x !== "object") return undefined;
  const c = x as Record<string, unknown>;
  const runs = n0(c.runs);
  if (runs === undefined) return undefined;
  return { runs, ...opt("done", n0(c.done)), ...opt("partial", n0(c.partial)), ...opt("failed", n0(c.failed)), ...opt("rateLimited", n0(c.rateLimited)) };
}

/**
 * GhostCLI's per-task counts for today from untrusted input (as {@link cleanByTask}, without the second percent).
 *
 * @param x - The raw value.
 */
function cleanTodayByTask(x: unknown): ProviderQuota["todayByTask"] {
  const b = cleanByTask(x);
  if (!b) return undefined;
  const { successPctAll: _all, ...rest } = b;
  return rest;
}

/** GhostCLI's per-task counts from untrusted input: whole counts, a percent from 0 to 100. */
function cleanByTask(x: unknown): ProviderQuota["byTask"] {
  if (!x || typeof x !== "object") return undefined;
  const c = x as Record<string, unknown>;
  const tasks = n0(c.tasks);
  if (tasks === undefined) return undefined;
  const pct = n0(c.successPct);
  const all = n0(c.successPctAll);
  return { tasks, done: n0(c.done) ?? 0, failed: n0(c.failed) ?? 0, stopped: n0(c.stopped) ?? 0, server: n0(c.server) ?? 0, limited: n0(c.limited) ?? 0, ...opt("successPct", pct !== undefined && pct <= 100 ? pct : undefined), ...opt("successPctAll", all !== undefined && all <= 100 ? all : undefined) };
}

/** "Where the work went" from untrusted input: one-line names and whole counts, at most {@link QUOTA_LIMITS}.moves. */
function cleanMoves(x: unknown): ProviderQuota["movedTo"] {
  if (!Array.isArray(x)) return undefined;
  const out = x.slice(0, QUOTA_LIMITS.moves).flatMap((m) => {
    const r = m && typeof m === "object" ? (m as Record<string, unknown>) : {};
    const name = line(r.name, QUOTA_LIMITS.nameChars);
    const tasks = n0(r.tasks);
    return name && tasks ? [{ name, tasks }] : [];
  });
  return out.length ? out : undefined;
}

/** The 7-day totals from untrusted input (whole counts; none when both are 0). */
function cleanWeek(x: unknown): ProviderQuota["week"] {
  const r = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
  const tokens = n0(r.tokens) ?? 0;
  const cacheRead = n0(r.cacheRead) ?? 0;
  return tokens || cacheRead ? { tokens, cacheRead } : undefined;
}

/** The sources of the week from untrusted input: a known kind, a one-line label, whole counts, a share 0..1. */
function cleanSources(x: unknown): QuotaSource[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const out = x.slice(0, QUOTA_LIMITS.sources).flatMap((m): QuotaSource[] => {
    const r = m && typeof m === "object" ? (m as Record<string, unknown>) : {};
    const label = line(r.label, QUOTA_LIMITS.nameChars);
    const kind = ["tasks", "remote", "bootkeh", "chat"].includes(r.kind as string) ? (r.kind as QuotaSource["kind"]) : undefined;
    const share = typeof r.share === "number" && Number.isFinite(r.share) ? Math.max(0, Math.min(1, r.share)) : 0;
    return label && kind ? [{ kind, label, tokens: n0(r.tokens) ?? 0, cacheRead: n0(r.cacheRead) ?? 0, share }] : [];
  });
  return out.length ? out : undefined;
}

function cleanBar(x: unknown): QuotaBar | null {
  if (!x || typeof x !== "object") return null;
  const b = x as Record<string, unknown>;
  const label = line(b.label, QUOTA_LIMITS.labelChars);
  if (!label) return null;
  const left = typeof b.left === "number" && Number.isFinite(b.left) ? Math.max(0, Math.min(1, b.left)) : undefined;
  return { label, ...opt("left", left), ...opt("used", n0(b.used)), ...opt("limit", n0(b.limit) || undefined), ...opt("resetAt", n0(b.resetAt) || undefined), ...opt("pace", typeof b.pace === "number" && Number.isFinite(b.pace) && b.pace > 0 ? Math.min(1, b.pace) : undefined), ...opt("outAt", n0(b.outAt) || undefined) };
}

/**
 * The strict reader of a quotas snapshot from untrusted input: known kinds and states only, short one-line texts,
 * whole numbers, shares clamped to 0..1, at most {@link QUOTA_LIMITS} rows and bars. A bad row is dropped.
 *
 * @param x - What arrived.
 * @returns The clean rows.
 */
export function cleanProviderQuotas(x: unknown): ProviderQuota[] {
  if (!Array.isArray(x)) return [];
  const out: ProviderQuota[] = [];
  for (const raw of x.slice(0, QUOTA_LIMITS.items)) {
    if (!raw || typeof raw !== "object") continue;
    const q = raw as Record<string, unknown>;
    const name = line(q.name, QUOTA_LIMITS.nameChars);
    if (typeof q.id !== "string" || !ID.test(q.id) || !name || !KINDS.includes(q.kind as QuotaKind)) continue;
    const h = q.health && typeof q.health === "object" ? (q.health as Record<string, unknown>) : undefined;
    const ms = n0(h?.ms);
    const at = n0(h?.at);
    const total = cleanCounts(q.total);
    const since = n0((q.total as Record<string, unknown> | undefined)?.since);
    const avg = typeof q.avgMinutes === "number" && Number.isFinite(q.avgMinutes) && q.avgMinutes >= 0 ? Math.round(Math.min(q.avgMinutes, 10_000) * 10) / 10 : undefined;
    const model = line(q.model, QUOTA_LIMITS.nameChars);
    out.push({
      id: q.id,
      kind: q.kind as QuotaKind,
      group: q.group === "chat" ? "chat" : "tasks",
      name,
      state: STATES.includes(q.state as QuotaState) ? (q.state as QuotaState) : "unknown",
      bars: Array.isArray(q.bars) ? q.bars.slice(0, QUOTA_LIMITS.bars).map(cleanBar).filter((b): b is QuotaBar => !!b) : [],
      ...opt("today", cleanCounts(q.today)),
      ...opt("tokensToday", n0(q.tokensToday) || undefined),
      ...opt("cacheReadToday", n0(q.cacheReadToday) || undefined),
      ...opt("week", cleanWeek(q.week)),
      ...opt("sources", cleanSources(q.sources)),
      ...opt("total", total ? { ...total, ...opt("since", since || undefined) } : undefined),
      ...opt("avgMinutes", avg),
      ...opt("byTask", cleanByTask(q.byTask)),
      ...opt("todayByTask", cleanTodayByTask(q.todayByTask)),
      ...opt("health", h && ms !== undefined && at ? { ok: h.ok === true, model: line(h.model, QUOTA_LIMITS.nameChars), ms, at } : undefined),
      ...opt("until", n0(q.until) || undefined),
      ...opt("batchTokens", n0(q.batchTokens)),
      ...opt("batchSavedUsd", typeof q.batchSavedUsd === "number" && Number.isFinite(q.batchSavedUsd) && q.batchSavedUsd >= 0 ? Math.round(Math.min(q.batchSavedUsd, 1e9) * 10_000) / 10_000 : undefined),
      ...opt("lastRateLimitAt", n0(q.lastRateLimitAt) || undefined),
      ...opt("model", model || undefined),
      ...opt("readAt", n0(q.readAt) || undefined),
      ...opt("offWhy", OFF_WHY.includes(q.offWhy as QuotaOffWhy) ? (q.offWhy as QuotaOffWhy) : undefined),
      ...opt("movedTo", cleanMoves(q.movedTo)),
      ...opt("movedAwayToday", n0(q.movedAwayToday) || undefined),
      ...opt("takenOverToday", n0(q.takenOverToday) || undefined),
    });
  }
  return out;
}
