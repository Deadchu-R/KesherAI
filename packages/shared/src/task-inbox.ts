import type { WorkRollup } from "./work-estimate.js";
import type { PlanData } from "./eta-plan.js";
/**
 * The task inbox (docs/RESEARCH_LOG.md, "A task inbox"): coding tasks Claude (or Roee from the phone, or the Kesher
 * Cloud hub) writes to the `kesher-inbox` git branch; KesherAI on the PC lists them, runs each one with the executor it
 * names, checks the work itself and returns it as a branch for Claude to review. These are the shapes the server
 * sends to the page (`GET /api/task-inbox`), shared so the page and the server agree.
 */
import type { CategoryEstimate } from "./time-estimates.js";
import type { InboxModel } from "./inbox-models.js";
import type { AgentLabel } from "./agent-label.js";
import { freeTierTrains } from "./training-risk.js";
import { isTextModelId, textModelsOnly } from "./text-models.js";
import type { ClaudeSettings, ClaudeState } from "./claude-code.js";
import type { CodexSettings, CodexState } from "./codex.js";
import type { InboxCounts } from "./inbox-counts.js";

/**
 * Who does a task: `auto` resolves by the routing table (see `routeTask` in packages/core/src/task-inbox.ts).
 * `opencode`: a code task on the user's flat OpenCode Go plan, run by itself in a code chat (no Run press: it is the
 * user's own API key, not an agent's account), on a cheap model for size S and a strong one for M and L.
 * `claude`: a code task for Claude Code on this PC (claude-code.ts), signed in with the user's own subscription; it
 * waits for the user's Run tap by default. Never picked by `auto` (it spends the same limits as the Claude app).
 * `codex`: a code task for OpenAI Codex CLI on this PC (codex.ts), signed in with the user's ChatGPT plan; only tasks
 * safe for a service that may train. Never picked by `auto`, off by default (the ChatGPT Plus trial, 14.12).
 */
export type InboxExecutor = "auto" | "antigravity" | "local" | "opus" | "gemini" | "opencode" | "ghostcli" | "gemini-code" | "gemini-chat" | "claude" | "codex";

/** How big a task is (research reports' "Size S/M/L"; picks the OpenCode Go model). */
export type InboxSize = "S" | "M" | "L";

/** The connection id of the user's OpenCode Go plan (packages/providers/src/presets.ts). */
export const OPENCODE_PROVIDER = "opencode-go";

/** Settings > Task inbox > OpenCode Go (config `taskInbox.opencode`). */
export interface OpencodeSettings {
  /**
   * Allow free services that may train on my code (Gemini free, Mistral, NVIDIA, OpenCode Contributor); only low-risk,
   * non-security tasks are sent ({@link safeForTrainingProvider}). On by default (Roee, 2026-11-23); off: only Beam
   * Free, Z.ai, OpenRouter's `:free` and Cloudflare models run.
   */
  freeTrainingOk?: boolean;
  /** Off: no task goes to OpenCode Go, by hand or as the gap filler. */
  enabled: boolean;
  /** The model for small (S) tasks: cheap and fast. */
  small: string;
  /** The model for medium and large (M, L) tasks: strong. */
  strong: string;
  /** OpenCode Go tasks a day (its plan has one shared monthly allowance; this keeps a day from eating it). */
  dailyCap: number;
  /**
   * Try the plan's free models first (Beam Free: unlimited "for a limited time", 2026-11-23).
   * A task on a free model does not count toward `dailyCap`; when they are gone or fail, the paid order takes over.
   */
  useFree?: boolean;
  /**
   * Send heavy tasks without sensitive content to a flat-rate relay the user pays for (GhostCLI), before the paid plan's
   * models; outside the daily cap (Roee, 25.11: a one-month trial).
   */
  useRelay?: boolean;
  /** How much the model thinks in a task run (`reasoning_effort`); empty: the model's own default. Absent counts as the default, low. */
  thinking?: "low" | "high" | "";
}

/** The most GhostCLI tasks at once the owner may choose (more than 3 drew "too many requests" on 11.12). */
export const GHOSTCLI_MAX_PARALLEL = 12;

/**
 * Settings > Task inbox > GhostCLI (config `taskInbox.ghostcli`): the flat-rate relay as its own executor (Roee, 27.11:
 * GhostCLI and OpenCode Go are different services). It runs code tasks with KesherAI's coding agent like OpenCode Go,
 * but with its own on/off, daily cap, model order, 429 tracking and counters.
 */
export interface GhostcliSettings {
  /** Off: no task runs on GhostCLI (given by hand or sent as a heavy task). */
  enabled: boolean;
  /** GhostCLI tasks a day (it is "unlimited" by its terms; this keeps one day from running away). */
  dailyCap: number;
  /** The models to try, in order (`ghostcli/<model>`); empty: the relay's own list with Sonnet first ({@link relayCheapFirst}). */
  models: string[];
  /**
   * Send heavy (M/L) OpenCode tasks without sensitive content to GhostCLI while it answers (they become GhostCLI tasks).
   * Absent: the older `opencode.useRelay` setting decides.
   */
  takeHeavy?: boolean;
  /**
   * Run GhostCLI tasks only in the 3-hour bands where it works well (Roee, 29.11; {@link allowedRelayBands}). Off: it
   * runs at every hour, as before. Default on.
   */
  goodHoursOnly: boolean;
  /** GhostCLI tasks that run at once (1–5, default 3); each has its own worktree. One after a "too many at once" answer, for an hour. */
  parallel: number;
  /** Manual list of allowed bands (0 = 00–03 … 7 = 21–24, the PC's local day); empty or absent: the learned bands. */
  hours?: number[];
  /** How much the model thinks in a task run (`reasoning_effort`); empty: the model's own default. Absent counts as the default, low. */
  thinking?: "low" | "high" | "";
}

/** GhostCLI's defaults: on, 30 tasks a day, the relay's own best-first order, only at its good hours. */
export const GHOSTCLI_DEFAULTS: GhostcliSettings = { enabled: true, dailyCap: 300, models: [], goodHoursOnly: true, parallel: 3, thinking: "low" };

/**
 * Settings > Task inbox > Gemini code (config `taskInbox.geminiCode`): the user's free AI Studio Gemini key (the one the
 * research route already uses) as a code executor, to save Claude's tokens. It runs like OpenCode Go (own worktree and
 * branch, allowed paths, checks, merge request) on one Gemini Flash model. Only small and medium tasks without sensitive
 * content: the free tier may train on prompts, so a task must pass {@link safeForTrainingProvider}.
 */
export interface GeminiCodeSettings {
  /** Off: no task runs on Gemini code. */
  enabled: boolean;
  /** The model (`gemini/<id>`, a Gemini Flash model); a Flash model by default. */
  model: string;
  /** Gemini code tasks a day (the free key's own daily limit is the real ceiling). */
  dailyCap: number;
  /** Allow tasks to go to the free tier although it may train on prompts (only low-risk, non-security tasks). Default on. */
  freeTrainingOk?: boolean;
  /** How much the model thinks in a task run (`reasoning_effort`); empty: the model's own default. Absent counts as the default, low. */
  thinking?: "low" | "high" | "";
}

/** Gemini code's defaults: on, a current Flash model, 30 tasks a day, training allowed for safe tasks. */
export const GEMINI_CODE_DEFAULTS: GeminiCodeSettings = { enabled: true, model: "gemini/gemini-2.5-flash", dailyCap: 30, freeTrainingOk: false, thinking: "low" };

/**
 * Settings > Task inbox > Gemini chat (config `taskInbox.geminiChat`; docs/GEMINI_MCP.md, "Code"): a Gemini chat agent that
 * takes ONE small low-risk code task with the connector's `kesher_next_code` and sends back a diff. KesherAI checks the diff,
 * applies it on a `gem/*` branch, runs the task's checks and pushes that branch; it never merges.
 */
export interface GeminiChatSettings {
  /** Off: no task is offered to a chat agent (a lease already given still ends normally). */
  enabled: boolean;
  /** Diffs taken in a day (a day is the local date on this PC). */
  dailyCap: number;
}

/** Gemini chat's defaults: on (low-risk tasks only, always), 60 a day (Roee, 3.12: our own caps are generous; Gemini's own limits are its concern). */
export const GEMINI_CHAT_DEFAULTS: GeminiChatSettings = { enabled: true, dailyCap: 60 };

/** Gemini chat now, for its settings card and the quotas page. */
export interface GeminiChatState {
  /** Diffs taken in today. */
  used: number;
  /** Tasks offered to a chat agent right now (waiting for its diff or ready for it). */
  offered: number;
}

/** Task sizes Gemini code takes (the free key's small context and request limits). */
export const GEMINI_CODE_SIZES: readonly string[] = ["S", "M"];

/** Gemini code's state for its settings card and the queue. */
export interface GeminiCodeState {
  /** The "gemini" connection exists with a key. */
  ready: boolean;
  /** Tasks started today (UTC). */
  used: number;
  /** The model is cooling down after a 429 or a quota error: no task starts before this (ms since epoch). */
  until?: number;
}

/** GhostCLI's state for its settings card and the queue (like {@link OpencodeState}, counted on its own). */
export interface GhostcliState {
  /** When GhostCLI runs tasks (the good-hours schedule), for the card. */
  hours?: GhostcliHours;
  /** A GhostCLI connection exists and has a key. */
  ready: boolean;
  /** Tasks started today (UTC). */
  used: number;
  /** Every model is cooling down after a 429: no task starts before this (ms since epoch). */
  until?: number;
  /** Models cooling down after a 429: model id → when it is free again (ms). Only those still cooling. */
  cooldowns?: Record<string, number>;
  /** The models its connection lists (`ghostcli/<model>`), for the order picker. */
  models: string[];
  /** The last availability check: whether it answered, and when (ms). */
  answering?: boolean;
  checkedAt?: number;
}

/**
 * A task's executor read from older saved data and task files: a task given to GhostCLI used to be an OpenCode task
 * pinned to the relay (`executor: opencode` + `model: ghostcli/*` or a `ghostcli/<model>`); it is a GhostCLI task now.
 *
 * @param executor - The saved executor.
 * @param model - The saved model, if any.
 * @returns The executor to use.
 */
export function ghostcliCompat<E extends string>(executor: E, model: string | undefined): E | "ghostcli" {
  return executor === "opencode" && !!model && /^ghostcli\//.test(model) ? "ghostcli" : executor;
}

/** The defaults: a cheap model for small work, a stronger (still cheap) one for the rest, 15 a day. */
// Defaults by cost (Go plan, 2026-11-22, requests a month): Kimi K3 ~98 (44 requests spent a 5-hour window and 20% of
// the month), MiMo-V2.6-Pro ~3,260, MiMo-V2.6-Flash ~30,100. An agent task makes tens of requests, so the cheap pair.
export const OPENCODE_DEFAULTS: OpencodeSettings = { enabled: true, small: "opencode-go/mimo-v2.6-flash", strong: "opencode-go/mimo-v2.6-pro", dailyCap: 15, freeTrainingOk: false, thinking: "low" };

/**
 * The OpenCode Go model for a task, by its size: the cheap one for S, the strong one for M and L (like OpenCode's own
 * `small_model` beside `model`, and Cline's separate Plan and Act models). A task's own `model` that names an OpenCode
 * Go model wins.
 *
 * @param t - The task's size and model.
 * @param s - The OpenCode Go settings.
 * @returns The KesherAI model id (`opencode-go/<model>`).
 */
export function opencodeModelFor(t: { size?: InboxSize; model?: string }, s: Pick<OpencodeSettings, "small" | "strong">): string {
  if (t.model?.startsWith(`${OPENCODE_PROVIDER}/`)) return t.model;
  return t.size === "S" ? s.small || OPENCODE_DEFAULTS.small : s.strong || OPENCODE_DEFAULTS.strong;
}

/**
 * The models a task falls back to when its own model answers 429, in order (after the configured small and strong
 * ones). Kimi is never here: it has ~98 requests a month, so it runs only when the user configured or chose it.
 */
/** OpenCode Go's free models (unlimited while the offer lasts), tried first when `useFree` is on and the connection lists them. */
// Not the "Contributor" free models (Iceman Contributor Free): those answer 400 without the plan's data-sharing
// opt-in, and sharing Roee's code for training is not wanted.
export const OPENCODE_FREE_MODELS: readonly string[] = ["opencode-go/beam-free"];

/** Whether a model is one of the plan's free ones (does not count toward the daily cap). */
/** OpenRouter's free tier without a credit purchase: 50 requests a day (20 a minute); failed attempts count (2026-11-23). */
export const OPENROUTER_FREE_DAILY = 50;

/** OpenRouter's free router (`openrouter/free`: picks an open free model by itself), as a KesherAI model id. */
export const OPENROUTER_FREE_ROUTER = "openrouter/openrouter/free";

/** Z.ai's free models (one request at a time; unpublished daily caps), as KesherAI model ids; the first is the coding one. */
export const ZAI_FREE_MODELS: readonly string[] = ["zai/glm-4.7-flash", "zai/glm-4.5-flash"];

/**
 * One free service the inbox may use for S code tasks after Beam Free, before paid models (2026-11-23). Only the models
 * `allowed` accepts may ever run unattended; `trainsOnData` ones also need the user's `freeTrainingOk`.
 */
export interface FreeProvider {
  /** The connection id (`zai`, `openrouter`, `mistral`, `nvidia-nim`; `opencode-go` for its contributor models). */
  id: string;
  /** Shown in the settings card. */
  name: string;
  /** Its free tier may use prompts and outputs for training (training-risk.ts): used only when `freeTrainingOk` is on. */
  trainsOnData: boolean;
  /** The free requests a day, when the service states one (absent: counted for the card, never limited here). */
  dailyLimit?: number;
  /** Whether a KesherAI model id (`<connection>/<model>`) is one this service's free tier covers. */
  allowed: (id: string) => boolean;
  /** The models to try, in order, from those the connection lists now. */
  pick: (listed: readonly string[]) => string[];
}

/** Coding-model names first (stable otherwise), at most `max`. */
const coderFirst = (ids: readonly string[], max: number): string[] => [...ids].sort((a, b) => Number(/coder|devstral|codestral/i.test(b)) - Number(/coder|devstral|codestral/i.test(a))).slice(0, max);

/**
 * Whether a KesherAI model id is one of OpenRouter's FREE models: the free router, or `openrouter/<provider>/<model>:free`.
 * Any other OpenRouter id (paid) is never allowed in the inbox ({@link inboxModelAllowed}).
 *
 * @param id - The KesherAI model id.
 */
export function isOpenrouterFreeModel(id: string): boolean {
  return id === OPENROUTER_FREE_ROUTER || /^openrouter\/[\w.-]+\/[\w.-]+:free$/.test(id);
}

/** Cloudflare Workers AI: the free 10,000 Neurons a day (resets 00:00 UTC) cover only a few small tasks. */
const isCloudflareModel = (id: string): boolean => /^cloudflare-ai\/@cf\/[\w./:-]+$/.test(id);
/**
 * Gemini's free tier: the Flash and Flash-Lite text models only (never Pro, and never the speech, audio, live or
 * picture models whose names also hold "flash", such as `gemini-2.5-flash-preview-tts`).
 */
const isGeminiFree = (id: string): boolean => /^gemini\/(models\/)?gemini-[\w.-]*flash[\w.-]*$/i.test(id) && isTextModelId(id);

/** Gemini models known to run code tasks well, best first (compared without the `models/` part). */
export const GEMINI_CODE_GOOD: readonly string[] = ["gemini/gemini-2.5-flash", "gemini/gemini-2.5-flash-lite"];

/**
 * Orders free Gemini models for a code task: the known good ones first ({@link GEMINI_CODE_GOOD}), then stable before
 * preview/experimental, then Flash before Flash-Lite. Only free text models are kept.
 *
 * @param listed - The models the Gemini connection lists.
 */
export function geminiCodeOrder(listed: readonly string[]): string[] {
  const plain = (id: string): string => id.replace(/^gemini\/models\//i, "gemini/").toLowerCase();
  const good = (id: string): number => {
    const i = GEMINI_CODE_GOOD.indexOf(plain(id));
    return i < 0 ? GEMINI_CODE_GOOD.length : i;
  };
  const rank = (id: string): number[] => [good(id), Number(/preview|exp/i.test(id)), Number(/lite/i.test(id))];
  return listed.filter(isGeminiFree).sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    return ra[0]! - rb[0]! || ra[1]! - rb[1]! || ra[2]! - rb[2]!;
  });
}

/** Services that are chat/research only: too small for an agent loop, never in the inbox's coder order. */
export const CHAT_ONLY_PROVIDERS: readonly string[] = ["sambanova", "cohere", "ollama-cloud"];

const isContributorFree = (id: string): boolean => /^opencode-go\/[\w.-]*contributor-free$/.test(id);

/** The free services, in the order they are tried (after Beam Free). */
export const FREE_PROVIDERS: readonly FreeProvider[] = [
  // Z.ai: API data is not used for training unless the user agrees; one request at a time.
  { id: "zai", name: "Z.ai", trainsOnData: freeTierTrains("zai"), allowed: (id) => ZAI_FREE_MODELS.includes(id), pick: (l) => ZAI_FREE_MODELS.filter((m) => l.includes(m)).slice(0, 1) },
  {
    id: "openrouter",
    name: "OpenRouter",
    trainsOnData: freeTierTrains("openrouter"),
    dailyLimit: OPENROUTER_FREE_DAILY,
    allowed: isOpenrouterFreeModel,
    // The free router first, then up to two listed `:free` models (coder ones first).
    pick: (l) => {
      const free = l.filter(isOpenrouterFreeModel);
      return [...free.filter((m) => m === OPENROUTER_FREE_ROUTER), ...coderFirst(free.filter((m) => m !== OPENROUTER_FREE_ROUTER), 2)];
    },
  },
  // Workers AI: ~10,000 Neurons a day for every account; the best coding model it lists (low priority: a small allowance).
  { id: "cloudflare-ai", name: "Cloudflare", trainsOnData: freeTierTrains("cloudflare-ai"), allowed: isCloudflareModel, pick: (l) => l.filter((m) => isCloudflareModel(m) && /coder/i.test(m)).slice(0, 1) },
  // Gemini's free key: Flash first, then Flash-Lite; Google's free tier may use prompts to improve its products.
  { id: "gemini", name: "Gemini", trainsOnData: freeTierTrains("gemini"), allowed: isGeminiFree, pick: (l) => geminiCodeOrder(l).slice(0, 2) },
  // The free "Experiment" plan: 1 request/s; its data may train models.
  { id: "mistral", name: "Mistral", trainsOnData: freeTierTrains("mistral"), allowed: (id) => /^mistral\/[\w.:-]+$/.test(id), pick: (l) => coderFirst(l.filter((m) => m.startsWith("mistral/")), 2) },
  // The free trial key (testing and evaluation only): ~40 requests/min; its data may train models.
  { id: "nvidia-nim", name: "NVIDIA", trainsOnData: freeTierTrains("nvidia-nim"), allowed: (id) => /^nvidia-nim\/[\w./:-]+$/.test(id), pick: (l) => coderFirst(l.filter((m) => m.startsWith("nvidia-nim/")), 2) },
  // OpenCode's "Contributor" free models answer only with the data-sharing opt-in.
  { id: "opencode-go", name: "OpenCode Contributor", trainsOnData: freeTierTrains("opencode-go"), allowed: isContributorFree, pick: (l) => l.filter(isContributorFree).slice(0, 1) },
  // The same services through the keys entered once in Settings › Accounts › Free cloud helpers (Roee, 24.11: no
  // second key in Connections). Same rules as their Connections twins.
  { id: "fc-zhipu", name: "Z.ai (free cloud)", trainsOnData: freeTierTrains("fc-zhipu"), allowed: (id) => /^fc-zhipu\/glm-[\w.-]*flash$/i.test(id), pick: (l) => l.filter((m) => /^fc-zhipu\/glm-[\w.-]*flash$/i.test(m)).sort().reverse().slice(0, 1) },
  {
    id: "fc-openrouter",
    name: "OpenRouter (free cloud)",
    trainsOnData: freeTierTrains("fc-openrouter"),
    allowed: (id) => id === "fc-openrouter/openrouter/free" || /^fc-openrouter\/[\w.-]+\/[\w.-]+:free$/.test(id),
    pick: (l) => {
      const free = l.filter((m) => m === "fc-openrouter/openrouter/free" || /^fc-openrouter\/[\w.-]+\/[\w.-]+:free$/.test(m));
      return [...free.filter((m) => m === "fc-openrouter/openrouter/free"), ...coderFirst(free.filter((m) => m !== "fc-openrouter/openrouter/free"), 2)];
    },
  },
  { id: "fc-cloudflare", name: "Cloudflare (free cloud)", trainsOnData: freeTierTrains("fc-cloudflare"), allowed: (id) => /^fc-cloudflare\/@cf\/[\w./:-]+$/.test(id), pick: (l) => l.filter((m) => /^fc-cloudflare\/@cf\//.test(m) && /coder/i.test(m)).slice(0, 1) },
];

/** A flat-rate relay the user pays for (GhostCLI): heavy tasks without sensitive content, not counted in OpenCode Go's day. */
export interface RelayProvider {
  /** The connection id (Settings › Connections). */
  id: string;
  /** Shown in the task card and the settings. */
  name: string;
  /** Whether a KesherAI model id is one of its models. */
  allowed: (id: string) => boolean;
  /** The models to try, best first, from what the connection lists. */
  pick: (listed: readonly string[]) => string[];
}

/** Fable / Mythos first (Roee, 10.12), then Opus, then Sonnet, then GLM 5.x and the rest; Haiku-size models are skipped (heavy tasks only). */
const relayRank = (id: string): number => (/fable|mythos/i.test(id) ? 0 : /opus/i.test(id) ? 1 : /sonnet/i.test(id) ? 2 : /glm-5/i.test(id) ? 3 : 4);

/**
 * The relay's models with the cheaper default first: Sonnet before the strongest ones (Roee's standing rule, 14.12: a
 * cheap default for every provider). Used when the user set no model order; the rest keeps the relay's order.
 *
 * @param listed - The relay's models, strongest first.
 * @returns The same models, Sonnet ones first.
 */
export const relayCheapFirst = (listed: readonly string[]): string[] => [...listed].sort((a, b) => Number(!/sonnet/i.test(a)) - Number(!/sonnet/i.test(b)));

/**
 * The reasoning level for a self-work run's chat (12-MP: local model tasks have a cheap default, low).
 *
 * @param modelId - The run's model (`llamacpp/…`, a `quick-…` engine or a paired `main/…` one).
 * @param setting - `taskInbox.localThinking`.
 * @returns The level to set on the chat, or undefined for another model or when the setting is the model's own.
 */
export function selfWorkThinking(modelId: string | undefined, setting: "low" | "high" | "" | undefined): "low" | "high" | undefined {
  if (!modelId || !/^(main\/)?(llamacpp|quick-[\w-]+|ollama|lmstudio|engine-[\w-]+)\//.test(modelId)) return undefined;
  return (setting ?? "low") || undefined;
}

/** The relays the task inbox can use. */
export const RELAY_PROVIDERS: readonly RelayProvider[] = [
  {
    id: "ghostcli",
    name: "GhostCLI",
    allowed: (id) => /^ghostcli\/[\w./:-]+$/.test(id),
    // The best three, and Astra beside them (Roee, 22.12): it ranks last, but must be listed to be picked and compared.
    pick: (l) => {
      const all = l.filter((m) => m.startsWith("ghostcli/") && isTextModelId(m) && !/haiku|mini|nano|flash/i.test(m)).sort((a, b) => relayRank(a) - relayRank(b));
      return all.filter((m, i) => i < 3 || /astra/i.test(m));
    },
  },
];

/**
 * The relay model a typed name means: the full id, the name without `ghostcli/`, or the only listed model that has all
 * the name's parts ("astra-6.3" for `ghostcli/gpt-6.3-astra`).
 *
 * @param want - What was typed.
 * @param listed - The model ids the relay lists now.
 * @returns The full model id, or undefined when none or several match.
 */
export function matchRelayModel(want: string, listed: readonly string[]): string | undefined {
  const w = want.trim().toLowerCase().replace(/^ghostcli\//, "");
  if (!w) return undefined;
  const bare = listed.map((id) => ({ id, name: id.toLowerCase().replace(/^ghostcli\//, "") }));
  const exact = bare.find((m) => m.name === w) ?? bare.find((m) => m.name.endsWith(`/${w}`));
  if (exact) return exact.id;
  const parts = w.split(/[^a-z0-9]+/).filter(Boolean);
  const hits = bare.filter((m) => parts.every((part) => m.name.split(/[^a-z0-9]+/).includes(part)));
  return parts.length && hits.length === 1 ? hits[0]!.id : undefined;
}

/** The relay a model id belongs to. */
export const relayProviderOf = (id: string): RelayProvider | undefined => RELAY_PROVIDERS.find((p) => p.allowed(id));

/**
 * Whether a task may go to a relay (Roee, 25.11: "heavy tasks without sensitive information"): any size, but not high
 * risk, path-limited, and not marked sensitive. The text is not scanned here (Roee, 11.12: "remove the 'mentions a
 * security topic' check"): the task's sensitivity is worked out once when it enters the inbox ({@link taskSensitivity},
 * stored on the task) and this goes by that mark, except feature words alone (login, permissions, pairing: {@link RELAY_SOFT_WORD},
 * r-20261220-64). A task with no stored mark (a spec not added yet) is classified now.
 * The caller also scans the prompt for private data, and the leak guard hides secrets in every request.
 *
 * @param t - The task (with its stored `sensitivity` when it has one).
 * @returns `ok`, or `why` (English) it stays with the other models.
 */
export function safeForRelay(t: SensitivityInput & { sensitivity?: unknown }): { ok: boolean; why?: string } {
  if (t.risk === "high") return { ok: false, why: "high-risk tasks stay off the relay" };
  const paths = t.allowedPaths ?? [];
  if (!paths.length) return { ok: false, why: "the task has no path limit" };
  const bad = paths.find((g) => SECURITY_PATH.test(g) || /^\.github(\/|$)|(^|\/)\.env/.test(g) || UNLIMITED_PATH.test(g));
  // `!== undefined`: an empty path ("") is found too, and it is falsy.
  if (bad !== undefined) return { ok: false, why: `its paths touch a sensitive or unlimited area (${bad || "an empty path"})` };
  const mark = storedSensitivity(t);
  if (mark.level === "sensitive") {
    const hard = mark.reasons.filter((r) => !isRelaySoftReason(r));
    // A full list may have cut a security word off: it blocks as before (never let a cut list pass).
    if (hard.length || mark.reasons.length >= MAX_SENSITIVITY_REASONS) return { ok: false, why: `it is marked sensitive (${(hard.length ? hard : mark.reasons).join(", ").slice(0, 120)})` };
  }
  return { ok: true };
}

/**
 * Security-near words that name an ordinary app feature (a login screen, a permission card, phone pairing, an installer
 * page, a sandbox folder). They keep a task off services that may train, but alone they do not keep it off the relay:
 * the relay still refuses security paths ({@link SECURITY_PATH}, checked again on the real files at commit), the
 * security words ({@link SECURITY_WORDS}), private data and high risk.
 */
const RELAY_SOFT_WORD = /^(?:login|permissions?|pairing|installer|sandbox\w*|[ובהלמשכ]{0,2}הרשא\S*)$/i;

/**
 * Whether one sensitivity reason alone may not block the relay (a {@link RELAY_SOFT_WORD}).
 *
 * @param r - A reason as {@link taskSensitivity} writes it (`word: login`).
 */
const isRelaySoftReason = (r: string): boolean => r.startsWith("word: ") && RELAY_SOFT_WORD.test(r.slice(6));

/** The task's stored sensitivity, or (no valid stored mark) the one worked out now. */
function storedSensitivity(t: SensitivityInput & { sensitivity?: unknown }): TaskSensitivity {
  return isTaskSensitivity(t.sensitivity) ? t.sensitivity : taskSensitivity(t);
}

/**
 * Whether a task touches security: high risk, a path in a security area, or a security subject in its text (English or
 * Hebrew). Same answer as {@link taskSensitivity}; it reads the text even when the task has no path limit (a research
 * task has none), so a security question is never taken for a harmless one.
 *
 * @param t - The task.
 */
export function touchesSecurity(t: SensitivityInput): boolean {
  return taskSensitivity(t).level === "sensitive";
}

/** A task's sensitivity (see {@link taskSensitivity}): stored on the task when it is added and when its text changes. */
export interface TaskSensitivity {
  /** `sensitive`: only Claude or the local model may take it by themselves; `clean`: any executor may. */
  level: "sensitive" | "clean";
  /** Why it is sensitive (English, short: `high-risk`, `path: <glob>`, `word: <matched word>`, `private data`); empty when clean. */
  reasons: string[];
}

/** The most reasons a stored sensitivity keeps (the chip's tooltip and the chat list stay short). */
const MAX_SENSITIVITY_REASONS = 6;

/** What {@link taskSensitivity} reads of a task. */
export type SensitivityInput = { kind?: string; risk?: string; allowedPaths?: readonly string[]; title?: string; goal?: string; readFirst?: string; acceptance?: string; outOfScope?: string };

/**
 * Classifies a task as sensitive or clean, once when it is added (and again when its text changes); the relay, the
 * training-service guard and the routing go by the stored mark. Sensitive: high risk, a security or `.github`/`.env`
 * path, or a security subject in its text ({@link SECURITY_WORDS} always; {@link SECURITY_CONTEXT_WORDS} too unless it
 * is a design-board task, whose only output is mock-up JSON). Ordinary words that only look like security (design
 * "tokens", token savings, translation "keys", developers/"מפתחים", "יסודי") do not count (Roee, 11.12). The privacy
 * scan of the prompt (personal data) is added by the caller, which has the owner's identity.
 *
 * @param t - The task (kind, risk, paths and text).
 * @returns The level and the matched reasons.
 */
export function taskSensitivity(t: SensitivityInput): TaskSensitivity {
  const reasons: string[] = [];
  if (t.risk === "high") reasons.push("high-risk");
  for (const g of t.allowedPaths ?? []) if (SECURITY_PATH.test(g) || /^\.github(\/|$)|(^|\/)\.env/.test(g)) reasons.push(`path: ${g}`);
  const text = [t.title, t.goal, t.readFirst, t.acceptance, t.outOfScope].filter(Boolean).join("\n");
  const words = new Set<string>();
  const scans = t.kind === "design" ? [SECURITY_WORDS] : [SECURITY_WORDS, SECURITY_CONTEXT_WORDS];
  for (const re of scans) for (const m of text.matchAll(new RegExp(re.source, "gi"))) words.add(m[0].trim().toLowerCase());
  for (const w of words) reasons.push(`word: ${w}`);
  return { level: reasons.length ? "sensitive" : "clean", reasons: reasons.slice(0, MAX_SENSITIVITY_REASONS) };
}

/**
 * Whether a stored value is a usable {@link TaskSensitivity} (a task file or a newer PC may carry anything).
 *
 * @param v - The value.
 */
export function isTaskSensitivity(v: unknown): v is TaskSensitivity {
  const s = v as Partial<TaskSensitivity> | null;
  return !!s && typeof s === "object" && (s.level === "sensitive" || s.level === "clean") && Array.isArray(s.reasons) && s.reasons.every((r) => typeof r === "string");
}

/** The free service a model id belongs to, when it is one of the free tier's models. */
export const freeProviderOf = (id: string): FreeProvider | undefined => FREE_PROVIDERS.find((p) => p.allowed(id));

/** Whether a model is a free one (the plan's Beam Free or a free service's): it does not count toward the daily cap. */
export const isFreeOpencodeModel = (id: string): boolean => OPENCODE_FREE_MODELS.includes(id) || !!freeProviderOf(id);

/**
 * The guard for the inbox's automatic runs. A model of a free service's connection (OpenRouter, Z.ai, Cloudflare, Gemini,
 * Mistral, NVIDIA) must be one of its free ones; one of a service that may train on data needs `freeTrainingOk`; the
 * chat-only services never run; other ids are the OpenCode Go plan's own.
 *
 * @param id - The KesherAI model id.
 * @param freeTrainingOk - The user's setting (default false).
 * @param relayOk - This task passed {@link safeForRelay} and the relay is on (default false).
 */
export function inboxModelAllowed(id: string, freeTrainingOk = false, relayOk = false): boolean {
  // A speech, picture or embedding model never runs a task, whatever service it is on.
  if (!isTextModelId(id) || CHAT_ONLY_PROVIDERS.some((p) => id.startsWith(`${p}/`))) return false;
  if (relayProviderOf(id)) return relayOk;
  const fp = freeProviderOf(id);
  if (fp) return !fp.trainsOnData || freeTrainingOk;
  // A model of a free service's connection that is not one of its free models is never allowed (paid ids included).
  return !FREE_PROVIDERS.some((p) => p.id !== OPENCODE_PROVIDER && id.startsWith(`${p.id}/`)) && !isContributorFree(id);
}

// A path limit that is no limit: empty, or a wildcard at the top ("**", "**/*", "*/**", "./**") reaches every folder.
const UNLIMITED_PATH = /^(\.?\/)?(\*|$)/;
/**
 * A security-sensitive file a relay or a service that may train must not change (checked on the real files at commit,
 * not only on the task's path patterns).
 *
 * @param path - A changed file.
 * @returns True when it is one.
 */
export function isSecurityFile(path: string): boolean {
  // Design boards are mock-up data, never security code (a board named cpu-gate.json was refused on "gate").
  if (/^tools\/design\/scenarios\/[\w.-]+\.json$/.test(path)) return false;
  return SECURITY_PATH.test(path) || /^\.github(\/|$)|(^|\/)\.env/.test(path);
}

const SECURITY_PATH = /(^|[/._@-])(auth|crypt|key|secret|token|passw|credential|permission|control-reviewer|relay-keys|hub-protocol|pairing|sandbox|gate|updates?|installer|cert|signing)/i;
// Security subjects: always sensitive. Bare "token", "key" and "relay" are not here (design tokens, token savings,
// translation keys, the phone relay); only their security compounds are. A Hebrew word must start a word (no letter
// before it, up to two one-letter prefixes ו ב ה ל מ ש כ), so "מפתחים" (developers) and "יסודי" (thorough) never match.
const SECURITY_WORDS = new RegExp(
  "\\b(?:security|secure|insecure|vulnerab\\w*|exploit\\w*|passwords?|passphrases?|passcodes?|secrets?|encrypt\\w*|decrypt\\w*|cryptograph\\w*|crypto|credentials?|cve(?:-\\d+(?:-\\d+)?)?|2fa|mfa|totp|keyrings?|keychains?|keystores?|private keys?|ssh keys?|signing keys?|encryption keys?|access keys?|secret keys?|jwts?|csrf|xss|sql injection|prompt injection|(?:token|key|secret|credential|data|privacy) leak\\w*|leak guard|privacy guard)\\b" +
    "|(?:\\b|_)api[ _-]?keys?\\b|\\b(?:access|auth|api|bearer|refresh|session|login|oauth|pairing|github|gh|npm|personal access) tokens?\\b" +
    "|(?<![\u05D0-\u05EA])[ובהלמשכ]{0,2}(?:אבטח|מאובטח|סיסמ|סיסמא|הצפנ|מוצפ|פענוח)" +
    "|(?<![\u05D0-\u05EA])[ובהלמשכ]{0,2}(?:סוד|סודות|סודי|סודיים|סודית|סודיות|פגיעות|פרצת|פרצות)(?![\u05D0-\u05EA])" +
    "|(?<![\u05D0-\u05EA])[ובהלמשכ]{0,2}(?:מפתח|מפתחות)[ -](?:API|הצפנה|גישה|פרטי|סודי|חתימה|SSH)(?![\u05D0-\u05EA])" +
    "|(?<![\u05D0-\u05EA])[ובהלמשכ]{0,2}(?:טוקן|טוקנים)[ -](?:גישה|API|הזדהות|התחברות)(?![\u05D0-\u05EA])",
  "i",
);
// Security-near subjects: sensitive for code and research, not for a design-board task (mock-up JSON only).
const SECURITY_CONTEXT_WORDS = new RegExp(
  "\\b(?:auth|authenticat\\w*|authori[sz]\\w*|oauth|login|permissions?|sandbox\\w*|pairing|sealing|installer|signing|code signing)\\b" +
    "|(?<![\u05D0-\u05EA])[ובהלמשכ]{0,2}(?:הרשא|הזדהות)",
  "i",
);

/**
 * Whether a task may be sent to a free service that may train on its prompts (Gemini free, Mistral, NVIDIA, OpenCode
 * Contributor): only a low-risk, small code task that stays away from anything security-sensitive. It never reads
 * files; the caller also runs the privacy scan on the prompt it sends.
 *
 * @param t - The task (its limits and text).
 * @param sizes - The sizes the service takes (default S only; Gemini code also takes M).
 * @returns `ok`, or `why` (English) it must stay with the other free options.
 */
export function safeForTrainingProvider(t: SensitivityInput & { size?: string; forbiddenPaths?: readonly string[]; sensitivity?: unknown }, sizes: readonly string[] = ["S"]): { ok: boolean; why?: string } {
  if (t.kind === "research") return { ok: false, why: "research and report tasks stay off training services" };
  if (t.risk !== "low") return { ok: false, why: "only low-risk tasks go to services that may train" };
  if (!sizes.includes(t.size ?? "")) return { ok: false, why: sizes.length === 1 && sizes[0] === "S" ? "only small (S) tasks go to services that may train" : `only ${sizes.join("/")} tasks go to this service that may train` };
  const paths = t.allowedPaths ?? [];
  if (!paths.length) return { ok: false, why: "the task has no path limit" };
  const bad = paths.find((g) => SECURITY_PATH.test(g) || /^\.github(\/|$)|(^|\/)\.env/.test(g) || UNLIMITED_PATH.test(g));
  // `!== undefined`: an empty path ("") is found too, and it is falsy.
  if (bad !== undefined) return { ok: false, why: `its paths touch a sensitive or unlimited area (${bad || "an empty path"})` };
  const mark = storedSensitivity(t);
  if (mark.level === "sensitive") return { ok: false, why: `it is marked sensitive (${mark.reasons.join(", ").slice(0, 120)})` };
  return { ok: true };
}

/**
 * The free service models to try for a small task, in order: each connected service's picks, skipping the ones that may
 * train on data unless allowed. Only what each connection lists now.
 *
 * @param listed - Per connection id, the models it lists (`<connection>/<model>`); absent: not connected.
 * @param freeTrainingOk - The user's setting.
 */
export function freeModelsFor(listed: Readonly<Record<string, readonly string[]>>, freeTrainingOk = false): string[] {
  // Text models only: a speech, picture or embedding model in a connection's list can never run a code task.
  return FREE_PROVIDERS.filter((p) => (freeTrainingOk || !p.trainsOnData) && listed[p.id]).flatMap((p) => p.pick(textModelsOnly(listed[p.id]!)));
}

/**
 * The free models to try first: on unless turned off, and only those the connection lists now (the offer is "for a
 * limited time"; an empty or unknown list means none).
 *
 * @param s - The OpenCode Go settings.
 * @param listed - The models the connection lists.
 */
export function opencodeFreeFirst(s: Pick<OpencodeSettings, "useFree">, listed: readonly string[]): string[] {
  return s.useFree === false ? [] : OPENCODE_FREE_MODELS.filter((m) => listed.includes(m));
}

export const OPENCODE_FALLBACKS: readonly string[] = ["opencode-go/mimo-v2.6-flash", "opencode-go/deepseek-v4.1-flash", "opencode-go/glm-5.3", "opencode-go/mimo-v2.6-pro"];

/** What the Go plan ($10) allows a month, per model (approximate, 2026-11-22), shown in the OpenCode card. */
export const OPENCODE_MONTHLY_REQUESTS: ReadonlyArray<{ id: string; name: string; requests: number }> = [
  { id: "opencode-go/beam-free", name: "Beam Free", requests: Infinity },
  { id: "opencode-go/kimi-k3", name: "Kimi K3", requests: 98 },
  { id: "opencode-go/mimo-v2.6-pro", name: "MiMo-V2.6-Pro", requests: 3260 },
  { id: "opencode-go/glm-5.3", name: "GLM-5.3", requests: 2640 },
  { id: "opencode-go/mimo-v2.6-flash", name: "MiMo-V2.6-Flash", requests: 30100 },
  { id: "opencode-go/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", requests: 43300 },
];

/**
 * The models OpenCode Go may use for a task, in order: the configured small and strong, then the fallbacks. No
 * duplicates; kimi appears only when configured.
 *
 * @param s - The OpenCode Go settings.
 */
export function opencodeModelOrder(s: Pick<OpencodeSettings, "small" | "strong">): string[] {
  return [...new Set([s.small || OPENCODE_DEFAULTS.small, s.strong || OPENCODE_DEFAULTS.strong, ...OPENCODE_FALLBACKS])];
}

/**
 * The first model that is not cooling down. `first` (the task's own pick) is tried before the order; `skip` models
 * (one that just answered 429) are never returned.
 *
 * @param order - The models in order (opencodeModelOrder).
 * @param until - Each model's cooldown end (ms since epoch); absent or past means free.
 * @param now - Now (ms).
 * @param first - The model to prefer, when free.
 * @param skip - Models to leave out.
 * @returns The model id, or undefined when all are cooling down.
 */
export function opencodeFreeModel(order: readonly string[], until: Readonly<Record<string, number>>, now: number, first?: string, skip: readonly string[] = []): string | undefined {
  const free = (m: string): boolean => !skip.includes(m) && (until[m] ?? 0) <= now;
  if (first && free(first)) return first;
  return order.find(free);
}

/**
 * The model the user set for a task (the picker or the task file), or undefined. While it is set nothing switches it: the
 * task waits or stops with a reason. `@low` / `@medium` / `@high` alone is Codex's effort, not a model.
 *
 * @param t - The task.
 */
export const pinnedModel = (t: { model?: string }): string | undefined => (t.model && !t.model.startsWith("@") && t.model !== "ghostcli/*" ? t.model : undefined);

/**
 * The reason a task with a set model stopped or waits, in Hebrew and English.
 *
 * @param model - The set model.
 * @param he - Why, in Hebrew.
 * @param en - Why, in English.
 */
export const pinnedReason = (model: string, he: string, en: string): string => `המודל ${model} נקבע ידנית למשימה, ולכן היא לא עוברת למודל אחר: ${he}. / The model ${model} was set by hand for this task, so it is not switched: ${en}.`;

/** A model id without its connection (`opencode-go/kimi-k3` → `kimi-k3`), for cards. */
export const opencodeModelName = (id: string): string => id.replace(new RegExp(`^(${OPENCODE_PROVIDER}|openrouter|mistral|nvidia-nim|zai)/`), "");

/**
 * What a task is: `code` (the default) changes the project; `research` only writes one report, either with Antigravity
 * (big research, needs the user's Run) or with the free Gemini key (small research, runs by itself); `design` writes a
 * design-doc board (tools/design/scenarios) for Claude to review and publish (design-tab.ts).
 */
export type InboxKind = "code" | "research" | "design";

/** How risky a task is (security, git, auth, releases are always `high`). */
export type InboxRisk = "low" | "medium" | "high";

/** Where a task came from (`device`: another of the user's devices, through Google Drive; it always waits for Run). */
export type InboxFrom = "claude" | "roee" | "self-work" | "hub" | "device";

/**
 * A task's state in the queue:
 * - `waiting`: ready; an Antigravity task waits for the user's Run on the PC, a local one for self-work.
 * - `queued`: handed on (to self-work through the board, or kept for Claude's own Opus agent).
 * - `running`, `needs-approval` (an agent step waits for the user), then one of the ends:
 * - `done`, `partial` (work kept as a `-partial` branch), `failed`, `declined` (refused by a rule),
 *   `deferred-quota` (the plan's quota ran out; Run again later), `skipped` (the user skipped it).
 * - `held`: made from a work-list item to be estimated; it never starts until it is released (23.12).
 * - `waiting-batch`: sent in a provider's batch (about half price; core batch-runner.ts), its answer comes within a day.
 */
export type InboxStatus = "waiting" | "queued" | "running" | "needs-approval" | "done" | "partial" | "failed" | "declined" | "deferred-quota" | "skipped" | "waiting-batch" | "held";

/** A task's priority in the dispatcher's order (absent = normal). */
export type InboxPriority = "high" | "normal" | "low";

/** A task as written in `tasks/<id>.md` (frontmatter and sections), after checking. */
export interface InboxTaskSpec {
  id: string;
  title: string;
  executor: InboxExecutor;
  /** `research`: the task writes one report (`docs/research/<id>.md`) and nothing else; absent = `code`. */
  kind?: InboxKind;
  /** `size: S|M|L` (absent: guessed from its limits, see `sizeOf` in packages/core/src/task-inbox.ts). */
  size?: InboxSize;
  risk: InboxRisk;
  from: InboxFrom;
  /** The branch or commit to start from (default `origin/main`: the project's main branch, which may be `master`). */
  base: string;
  allowedPaths: string[];
  forbiddenPaths: string[];
  /** The check KesherAI runs after the agent (only parts that are on the allowed command list). */
  check: string;
  maxMinutes: number;
  maxFiles: number;
  /** A model the task asks for (inside Antigravity); empty = the inbox's default. */
  model?: string;
  /** `local_ok: true`: the local model may carry it while Claude cools down (never an Antigravity task). */
  localOk?: boolean;
  /**
   * "Only this executor" (file: `only_this: true`; the "Who does it" toggle): the user wants to wait for the executor
   * named, so the quota failover never moves the task. Absent: the executor is a preference, and the task moves to one
   * with quota when its own has none.
   */
  onlyThis?: boolean;
  /** `priority: high|low` (absent = normal): weighs the task's place in the dispatcher's order (dispatch-order.ts). */
  priority?: InboxPriority;
  /** Roee's category (task-category.ts): the dispatcher orders by it first. Absent: guessed from the words and saved on load. */
  category?: import("./task-category.js").TaskCategory;
  /** The user picked the category by hand: kept, never guessed over. */
  categoryManual?: boolean;
  /** Sensitive or clean ({@link taskSensitivity}): worked out when the task is added and whenever its text changes. */
  sensitivity?: TaskSensitivity;
  /** `replaces: [ids]`: older tasks this one supersedes; the PC skips those that have not started, with a note. */
  replaces?: string[];
  /** The standing "what to research next" task (a fresh copy of a template, shown while Antigravity is idle; inbox-queue.ts). */
  standing?: boolean;
  /** For a standing copy: the template task it was copied from (none: the "what to research next" template). */
  standingOf?: string;
  goal: string;
  readFirst?: string;
  acceptance?: string;
  outOfScope?: string;
  report?: string;
  /** The research report this task came from (e.g. `docs/research/SYNTHESIS-2026-11-22.md`). */
  source?: string;
}

/** A second model's review of a finished task's diff against its goal and allowed paths. */
export interface InboxReview {
  verdict: "ok" | "doubtful" | "reject";
  reasons: string[];
  /** The model that reviewed. */
  model: string;
  /** The watchdog saw the agent work off the task (what it saw). */
  offTask?: string;
}

/** What KesherAI decided about one agent step (a permission request). */
export interface InboxDecision {
  at: number;
  verdict: "allow" | "deny" | "ask";
  /** The step as the agent named it, e.g. `pnpm add fuse.js` or `edit DownloadsHistory.tsx`. */
  what: string;
  /** Which rule decided, in English (the page translates the known ones). */
  rule: string;
  /** For `ask`: the user's answer. */
  answer?: "allow" | "deny" | "timeout";
  /** The tier this step met (always / ask / blocked); absent on older records (read it from the verdict). */
  tier?: import("./step-tiers.js").StepTier;
  /** The owner pressed Edit: this step was not run, and the agent was told to run this command instead. */
  edited?: string;
}

/** An agent step waiting for the user's answer. */
export interface InboxApprovalAsk {
  requestId: string;
  what: string;
  /** The agent's own words for why (its step title), if any. */
  why?: string;
  /** The working folder it runs in (shown as the branch, never a personal path). */
  where: string;
  /** Why KesherAI asks instead of deciding. */
  rule: string;
  /** When it is denied without an answer (ms since epoch). */
  until: number;
  /** The step's kind for "Always allow this kind" / "Block this kind" (see step-tiers.ts); absent: the step has no kind to remember. */
  ruleKey?: string;
  /** A command step: the card offers Edit (the owner changes the command; the edited one is checked again and runs). */
  editable?: boolean;
}

/** One check KesherAI ran on the work. */
export interface InboxCheck {
  name: string;
  command?: string;
  ok: boolean;
  /** A short result ("0 errors", "4 files inside the allowed paths") or the output's tail. */
  note: string;
}

/** How many stop reasons a task keeps. */
export const STOPS_KEPT = 10;

/** A task with everything the queue and the task page show. */
export interface InboxTaskView extends InboxTaskSpec {
  /** Last 20 coding CLI attempts, oldest first, retained across reassignment. */
  codingRuns?: { agent: "codex" | "claude"; at: number; ms: number; status: InboxStatus; limited: boolean; stopped: boolean }[];
  /** Eligible alternate for the current unsuccessful attempt. */
  codingFallback?: "codex" | "claude";
  status: InboxStatus;
  /** Made held and not yet released (stays through skip and unskip). */
  held?: boolean;
  /** The owner's own name and note for its agent run (agent-labels.ts; added by the route, not stored with it). */
  label?: AgentLabel;
  /** The executor after routing (`auto` resolved). */
  runBy: Exclude<InboxExecutor, "auto">;
  /** The branch the work goes to (`agy/<id>-<slug>`, `-partial` when kept unfinished). */
  branch: string;
  /** The board item it was put on (the shared task board). */
  boardId?: string;
  /**
   * A Gemini chat agent's hold on the task (docs/GEMINI_MCP.md, "Code"): the agent that leased it, the diffs KesherAI
   * refused so far (0 or 1; the second refusal fails the task), the reason shown to the agent on the last try, and the
   * executor the task had before the lease (restored when the lease runs out).
   */
  chat?: { agent?: string; tries: number; reason?: string; was: Exclude<InboxExecutor, "auto"> };
  /** The place in its executor's queue (1 = next), while the user has it queued (added by the PC's list, never stored). */
  queued?: number;
  /** The line of the work-list item its text names ("⬜ Title"; added by the PC's list, never stored). */
  workItem?: string;
  /** When it came into the queue (ms; absent on tasks from before the dispatcher: their id's date counts). */
  addedAt?: number;
  /** When the task last changed state, steps, executor or note (ms; stamped by the runner's save; the connector's `since` reads it). */
  updatedAt?: number;
  /**
   * Set by an add that made no new task: a design task for the same screen was already open, so the new change went
   * into its goal and this is that task (design-auto.ts findOpenDesignTask; added by the add, never stored).
   */
  existing?: true;
  /** A waiting task's place in the dispatcher's order (dispatch-order.ts; added by the PC's list, never stored; absent while the dispatcher is off). */
  order?: { rank: number; reason: import("./dispatch-score.js").DispatchText };
  /** A local-model task's board item while it is not ended: open = waits for the local agent, claimed = it works on it. */
  boardState?: "open" | "claimed";
  /** The model it ran on, as the agent named it. */
  modelUsed?: string;
  /** Claude Code only: what the run's answers used, in tokens (cache reads are the repeated context, the biggest part of the plan's quota). */
  tokenUse?: { input: number; cacheRead: number; cacheWrite: number; output: number; turns: number };
  /** It ran on a free service that may use prompts for training (the card says so). */
  mayTrain?: boolean;
  /** Set when the chosen model could not run (quota, unavailable) and another took over, e.g. "Claude Opus 4.6 → Claude Sonnet 4.6 (quota)". */
  modelFallback?: string;
  plan?: Array<{ content: string; status: string }>;
  steps?: number;
  /** How many times this task was stopped for no progress and put back (stuck-stop.ts; the second stop marks it failed). */
  stuckStops?: number;
  /** The branch of a run a KesherAI close (update, restart, crash) cut off: its work is saved and continued at the next start. */
  cutOff?: string;
  /** Runs in a row that KesherAI's restart cut off (restart-cuts.ts); cleared when a run ends. */
  restartCuts?: number;
  /** An earlier run's work folder was gone and the task continued from its pushed branch by itself (once). */
  folderGone?: boolean;
  /** The executors whose runs of this task failed (not by the user), for "failed on most providers"; cleared once it is done. */
  failedOn?: string[];
  /** Times a failure sent it back to the queue by itself (at most 2). */
  autoRetries?: number;
  /** Back in the queue after a failed Antigravity run: that retry starts without a Run tap; cleared when it begins. */
  retryByItself?: boolean;
  /** Why the last run did not succeed (kept when the task goes back to the queue), shown in its box; cleared once it is done. */
  lastFail?: { at: number; status: InboxStatus; note: string };
  /** The reason of every stop, oldest first (the last {@link STOPS_KEPT}): a move to another provider rewrites `note`, not these. */
  stops?: Array<{ at: number; by: Exclude<InboxExecutor, "auto">; note: string }>;
  /** Why the last run did not succeed and on whose side (task-failure.ts); cleared once it is done. */
  failure?: import("./task-failure.js").TaskFailure;
  /** The last steps in short (task-steps.ts), newest last, while it runs and after: the card's "what it does". */
  stepLog?: import("./task-steps.js").StepNote[];
  decisions?: InboxDecision[];
  /** What the run guard did: a rescue hint, a watchdog worry (newest last, at most 30). */
  watchLog?: Array<{ at: number; text: string }>;
  /** The second model's look at the finished diff (inbox-guard.ts). */
  review?: InboxReview;
  pending?: InboxApprovalAsk;
  checks?: InboxCheck[];
  files?: Array<{ path: string; added: number; removed: number }>;
  /** The diff (cut to about 60 KB) for the task page. */
  diff?: string;
  /** The commit the run's own changes are measured from (set when the run starts; the path checks diff against it). */
  baseSha?: string;
  headSha?: string;
  pushed?: boolean;
  /** The owner's answer in the review pane (Approve / Reject / Ask for changes); it counts only for the run that ended before it (task-review.ts). */
  ownerReview?: import("./task-review.js").OwnerReview;
  /** The agent's own short report. */
  summary?: string;
  /** Why it failed, was declined or deferred. */
  note?: string;
  /**
   * Marked "already built" by the owner (Tasks page, hub/phone or the connector's `done` action): the feature was
   * found in the code, so the task ended as done without a run; `note` is an optional commit or file that shows it.
   */
  built?: { at: number; note?: string };
  startedAt?: number;
  endedAt?: number;
  /** A free-Gemini research task's report (the result file carries it whole; the page shows it). */
  researchReport?: string;
  /** The research report is on main (its commit, short), merged by KesherAI itself (research-publish.ts). */
  merged?: string;
  /** For a free-Gemini task deferred by its quota: when it may try once more by itself (ms since epoch). */
  retryAt?: number;
  /** The one automatic retry after the quota reset was used (a second quota stop waits for the user). */
  autoRetried?: boolean;
  /**
   * A research run whose web search found nothing (not the model's failure) goes back once, after the search
   * cooldown: "waiting" until that run starts, then "used" (a second such failure ends it as failed).
   */
  searchRetry?: "waiting" | "used";
  /** The one automatic re-queue after a start failed with "a branch named … already exists" was used (2026-11-30). */
  /**
   * The user queued it to go next (Queue tap or the connector's queue action): their tap orders it inside its category,
   * and for Claude Code it is their start even with "Run tap per task" on. Saved, so it survives a restart.
   */
  queuedByUser?: boolean;
  /** The user took it out of the queue: nothing starts it until they queue, run or assign it again. */
  unqueued?: boolean;
  /** Its current or last run started without a Run tap (Antigravity, agy-unattended.ts). */
  byItself?: boolean;
  branchRetried?: boolean;
  /** How many times a research's web search came back empty (blocked); each wait is twice the one before (30, 60, 120 minutes). */
  searchTries?: number;
  /** Whether the result file was written to the inbox branch. */
  resultWritten?: boolean;
  /**
   * The PC asks "Run this task in Antigravity?" (shown on the PC and the phone, and sent through the hub): one ask is
   * one run, it is used up by the answer and expires after 30 minutes; a "yes" is never remembered.
   */
  runAsk?: InboxRunAsk;
  /**
   * The task was moved because its executor ran out of quota (quota-failover.ts): where from, when, and when that
   * executor is expected back (the row shows "↪ moved from X (quota)").
   */
  movedFrom?: InboxMove;
  /**
   * GhostCLI server cuts (502/52x, "did not complete the request") in a row for this task: kept on the task so a restart
   * does not reset it; cleared when a run ends any other way or the task moves on.
   */
  serverDrops?: number;
  /** When a stale-Run pass sent it to Claude's lead channel (the chain's `claude` step; sent once per task). */
  staleLeadAt?: number;
  /** Quota moves since the task last started (quota-failover.ts: at most 3 without a start in between). */
  moves?: number;
  /** When the PC last asked whether to move this hand-picked task (once per quota stop). */
  quotaAskAt?: number;
  /** Partial work handed to the next executor (task-handoff.ts): the note its prompt starts with, until that run ends. */
  handoff?: InboxHandoff;
  /** Every run of the task, oldest first (at most 8): the page shows the chain once there was a handoff. */
  chain?: HandoffStep[];
}

/** Where a continuation may go (task-handoff.ts): a failover target, or Claude's own Opus agent (security-sensitive or L work only). */
export type HandoffTarget = "ghostcli" | "opencode" | "gemini-code" | "antigravity" | "local" | "gemini" | "opus";

/** One run in a task's chain (the task page shows them in order). */
export interface HandoffStep {
  /** Who ran it. */
  by: Exclude<InboxExecutor, "auto">;
  /** It ran on a free model (OpenCode Go's free ones): shown as "OpenCode Go free". */
  free?: boolean;
  /** How the run ended. */
  status: InboxStatus;
  /** Files it changed (on the branch). */
  files: number;
  /** When it ended (ms). */
  at: number;
  /** What happened next and why ("handed to GhostCLI: a bigger leftover", "stays on Claude Code"); the task row shows the last one. */
  why?: string;
}

/** The handoff waiting for the next run (cleared when that run ends). */
export interface InboxHandoff {
  from: Exclude<InboxExecutor, "auto">;
  /** The next executor (Codex only for its own server cuts: the same task goes again on it). */
  to: HandoffTarget | "codex";
  /** When it was handed on (ms). */
  at: number;
  /** The branch the work continues from (absent when nothing was pushed). */
  branch?: string;
  /** The note, already through the leak guard (at most 40 lines). */
  note: string;
}

/** A quota move of a task. */
export interface InboxMove {
  from: Exclude<InboxExecutor, "auto">;
  /** When it moved (ms). */
  at: number;
  /** When the first executor is expected back (ms), when known. */
  back?: number;
  /**
   * Why it moved: absent = quota; `stale-run` = it waited too long for the user's Run tap; `claude-pull` = idle Claude
   * Code took it before it started (or after its GhostCLI run failed).
   */
  reason?: "stale-run" | "claude-pull";
  /** Set when a provider's usage limit caused the move (limit-fallback.ts): what kind of limit, for the row's line. */
  limit?: "rate" | "quota" | "session";
  /** With `stale-run`: the hours it had waited (the setting) when it moved. */
  waitedHours?: number;
  /** Executors it was moved away from before `from` (it never moves back to any of them: no bouncing). */
  via?: Array<Exclude<InboxExecutor, "auto">>;
}

/** A waiting "Run this task in Antigravity?" question. */
export interface InboxRunAsk {
  requestId: string;
  at: number;
  /** It expires then (ms since epoch). */
  until: number;
  /** Antigravity tasks left today when it was asked. */
  left: number;
  /**
   * Set when this is the "Next in line — Start?" ask after a task ended (the queue never starts a task by itself):
   * `done` is the title of the task that ended, `more` how many are in line behind this one.
   */
  next?: { done: string; more: number };
}

/** Settings > Task inbox (config `taskInbox`). */
export interface InboxSettings {
  /**
   * Autonomous work hours (autonomous-hours.ts): off by default; when on, nothing autonomous starts outside the weekly
   * schedule. An older config may still hold the one-window shape `{ enabled, from, to }`; every reader goes through
   * `normalizeSchedule` / `isInSchedule`.
   */
  autonomousHours?: import("./autonomous-hours.js").AutonomousHours;
  /** When a waiting update may install by itself (the weekly schedule; absent = always). */
  updateHours?: import("./autonomous-hours.js").AutonomousHours;
  /** Off: no fetching, no runs (the kill switch). */
  enabled: boolean;
  paused: boolean;
  /** Batch API (core batch-runner.ts): at night, research tasks without sensitive content go to a provider's batch (about half price, paid key). Off by default. */
  batchApi?: boolean;
  /** The git project on this computer whose `origin` holds the inbox branch. */
  repo?: string;
  /** The inbox branch's name (default `kesher-inbox`). */
  branch: string;
  fetchMinutes: number;
  /** Antigravity tasks a day (default 10). */
  dailyCap: number;
  /** OpenCode Go: the flat coding plan that takes S/M code tasks while Antigravity is out (absent: the defaults). */
  opencode?: OpencodeSettings;
  /** GhostCLI: the flat-rate relay, its own executor (absent: the defaults, GHOSTCLI_DEFAULTS). */
  ghostcli?: GhostcliSettings;
  /** Gemini code: the free Gemini key as a code executor (absent: the defaults, GEMINI_CODE_DEFAULTS). */
  geminiCode?: GeminiCodeSettings;
  /** Gemini chat: a chat agent of the Gemini connector that does small code tasks (absent: the defaults, GEMINI_CHAT_DEFAULTS). */
  geminiChat?: GeminiChatSettings;
  /** Claude Code on this PC (absent: the defaults, CLAUDE_DEFAULTS). */
  claude?: ClaudeSettings;
  /** OpenAI Codex CLI on this PC (absent: the defaults, CODEX_DEFAULTS: off). */
  codex?: CodexSettings;
  /** How much the local model thinks in a self-work run (local tasks run there); empty: the model's own default. Absent counts as low. */
  localThinking?: "low" | "high" | "";
  /** When a quota runs out: move waiting tasks to an executor with quota left (absent: FAILOVER_DEFAULTS). */
  failover?: Partial<import("./quota-failover.js").FailoverSettings>;
  /** Alerts to Claude through the lead channel when failures repeat (lead-alerts.ts; absent: off, 3 failures in 60 minutes). */
  leadAlerts?: Partial<import("./lead-alerts.js").LeadAlertSettings>;
  /** The lead's morning pass over the board (lead-morning.ts; absent: off, 07:30). It only proposes; the owner approves each card. */
  leadMorning?: Partial<import("./lead-morning.js").LeadMorningSettings>;
  /** Hand partial work to the next agent (task-handoff.ts; absent: on). */
  handoff?: boolean;
  /** A change to a screen (apps/web/src pages, components, CSS) opens a design task by itself (design-auto.ts; absent: on). */
  autoDesign?: boolean;
  /**
   * Hours an Antigravity task may wait for the user's Run tap before it moves to the next automatic executor (private
   * and security tasks never move; absent: 12; 0: off). See `pickStaleMove` in quota-failover.ts.
   */
  moveStaleHours?: number;
  /**
   * Where such a task goes, in order (Roee, 6.12): executor steps, `auto` (the roomiest other one) and `claude` (Claude's
   * lead channel). Absent: from the older single backup (see `staleChainOf` in quota-failover.ts), by default
   * GhostCLI → another available agent → Claude.
   */
  staleChain?: Array<import("./quota-failover.js").StaleStep>;
  /** The task dispatcher: queue order and "auto" routing (dispatch-order.ts; absent: DISPATCH_CONFIG_DEFAULTS). */
  dispatch?: Partial<import("./dispatch-order.js").DispatchConfig>;
  /** Research → tasks loop: tasks from research reports fill the Antigravity and local lines by themselves (default on). */
  loop?: boolean;
  /** The work feeder gives free coding agents their next task from the work list (off unless true; needs {@link loop}). */
  feeder?: boolean;
  /** The autonomy loop's code half (autonomy.ts): PRs for agent work, auto-merge of small tasks, self-release. */
  autonomy?: Partial<import("./autonomy.js").AutonomySettings>;
  /**
   * The safety ceiling in minutes (default 120): a run is stopped here whatever it does. The real stop is progress-based
   * (`stallMinutes`, `maxRequests`); a task's own `maxMinutes` counts too, the longer of the two wins.
   */
  maxMinutes: number;
  /** Stop a run when nothing changed (no changed file, no new step) for this many minutes (default 10). */
  stallMinutes?: number;
  /** Most agent requests (steps) one task may use (default 80). */
  maxRequests?: number;
  /** A running task with no new step or note for this many minutes is aborted as hung and its executor freed (10-240, default 45, 0 = off). */
  hangMinutes?: number;
  /** "Stop what is stuck" (stuck-stop.ts): in autonomous mode a run with no progress is stopped, requeued once, then failed. */
  stuckStop?: import("./stuck-stop.js").StuckStopSettings;
  /** The model inside Antigravity (empty: Gemini's default). */
  model: string;
  /**
   * Ask on the phone for each step the policy is unsure about (true), or approve once per task (false, the default):
   * the Run press approves the task, steps inside the policy go ahead, and unsure steps are refused and listed in the
   * result for review instead of waiting for an answer (Roee, 2026-11-21).
   */
  askSteps?: boolean;
  allowedPaths: string[];
  /** While allowedPaths is unset: take the project's code folders (off for installs from before the detection). */
  detectPaths?: boolean;
  forbiddenPaths: string[];
  /** Commands the agent may run without asking, and the only ones KesherAI runs as a task's check. */
  commands: string[];
  /** Checks KesherAI runs after every code task on top of its own check (`a && b`, each on `commands`; empty: none; unset: the project's own). */
  baseCheck?: string;
  /**
   * Per executor: ask "Next in line: X - Start?" when a task ends and another is queued (true), or start the next
   * queued task by itself (false). Antigravity defaults to asking (Roee, 2026-11-22); the local model to starting by itself.
   */
  askBeforeNext: { antigravity: boolean; local: boolean };
  /**
   * Seconds a start from the phone, the hub or the connector waits after an Antigravity run that failed within 3
   * minutes (agy-start.ts; absent: 90, 0: off). A press of Run on the PC itself never waits.
   */
  agyRestartGapSec?: number;
  /**
   * Start the lead again as a headless Claude Code run when it did not come back within 10 minutes after a restart
   * (lead-session.ts; absent or false: off, only the phone notice and the lead-channel note).
   */
  leadAutoResume?: boolean;
  /**
   * The night self-check (night-self-check.ts): 23:00-08:00, every 20 minutes, without a model, it starts waiting tasks
   * on an idle Claude Code, moves stuck ones and keeps a short night summary (absent: on).
   */
  nightSelfCheck?: boolean;
  /** Busy rules: Run waits while a game, an editor, or a busy graphics card is on. */
  notWhileGame: boolean;
  notWhileEditor: boolean;
  /** Percent; 0 = off. */
  gpuBusyPercent: number;
}

/** Why the PC is busy now, or free. */
export interface InboxBusy {
  free: boolean;
  reasons: string[];
  gpu?: number;
  games?: number;
}

/**
 * The inbox's `lastError` when the git program cannot be started (not installed, or not on PATH). The page shows its
 * own Hebrew and English text for it instead of the raw system message (on Windows, cmd.exe's "is not recognized").
 */
export const INBOX_GIT_MISSING = "Git for Windows is not installed / not found: install it from git-scm.com (or `winget install Git.Git`) and restart KesherAI.";

/** One relay attempt (GhostCLI), for its trial report. */
export interface RelayRun {
  /** When it ended (ms). */
  at: number;
  /** The task. */
  id: string;
  /** The model asked. */
  model: string;
  /** How it ended: a task status, `rate-limited` (the relay said "too many requests"), or a small check message's result. */
  status: InboxStatus | "rate-limited" | "probe-ok" | "probe-failed" | "handed-off";
  /** How long it ran (ms). */
  ms: number;
  /**
   * Why it ended, when it was not the model's own failure (Roee, 11.12: measure success without them): `server` =
   * GhostCLI's server did not complete the request (502/503/504, "did not complete the request"); else KesherAI's own
   * stop: `stop` = stopped by you, a watch reason (`stall`, `repeat`, `budget`, `ceiling`, `danger`), or `privacy` (a
   * file it read held a secret), or `guard` (one of KesherAI's own rules refused it: a path, a command, a folder; 14.12).
   * Only failures on GhostCLI's side count against it: the model's own failure (no `why`), `server` and limits.
   */
  why?: string;
}

/** One day of GhostCLI runs: attempts by how they ended, and tasks once each (see `RelayReport.byTask`). */
export interface RelayDay {
  runs: number;
  done: number;
  partial: number;
  /** Attempts that failed on GhostCLI's side: the model's own failure or its server (not KesherAI's stops). */
  failed: number;
  /** Attempts KesherAI or you stopped (not counted against GhostCLI). */
  stopped: number;
  rateLimited: number;
  byTask: NonNullable<RelayReport["byTask"]>;
  /** Tasks done ÷ (done + failed + server + limited): GhostCLI's side only. */
  successPct?: number;
}

/** The relay's last small "are you there" message. */
export interface RelayProbe {
  /** When (ms). */
  at: number;
  /** It answered with text. */
  ok: boolean;
  /** How long it took (ms). */
  ms: number;
  /** The model asked. */
  model: string;
  /** The start of the answer, or why it failed. */
  note: string;
  /** The models that answered this time (tasks go only to these), best first. */
  answered?: string[];
}

/** The relay's trial report (Roee, 25.11: is "unlimited" real?). */
export interface RelayReport {
  /** The last small check message, when one was sent. */
  health?: RelayProbe;
  /** Small check messages sent, and how many answered. */
  probes: number;
  probesOk: number;
  /** Attempts in the report (the last 200). */
  runs: number;
  done: number;
  partial: number;
  failed: number;
  /** Runs that stopped part way and were handed to the next agent (not counted as failed). */
  handedOff: number;
  /** Attempts KesherAI itself stopped (by you, its watch or its privacy guard): not counted as failed. */
  stopped?: number;
  /** Attempts GhostCLI's server did not complete (502/503/504, "did not complete the request"): not counted as failed. */
  server?: number;
  /** "Too many requests" answers: none means no limit was seen. */
  rateLimited: number;
  /**
   * Per task, not per attempt (Roee, 11.12): a task counts once. `done` = some model finished it (done or partial);
   * `failed` = models failed it and nothing of KesherAI's stopped it; `stopped` = KesherAI or you stopped it;
   * `server` = its attempts failed only because the server did not complete them; `limited` = it only met "too many
   * requests"; `handedOff` = it went on to another agent.
   */
  byTask?: { tasks: number; done: number; failed: number; stopped: number; server: number; limited: number; handedOff: number };
  /** Tasks done ÷ (done + failed), in percent: the models' own work, without KesherAI's stops, server errors and limits. */
  taskSuccessPct?: number;
  /**
   * GhostCLI's success (Roee, 14.12): tasks done ÷ (done + failed + server + limited), in percent: only failures on its
   * side (the model, its server, its limits) count; KesherAI's stops, guards and bugs and the retries of one task do not.
   */
  taskSuccessPctAll?: number;
  /** The same for today (from `dayStart`, when the report was asked with one): attempts, and tasks once each. */
  today?: RelayDay;
  /** The last one (ms). */
  lastRateLimitAt?: number;
  /** Average minutes of a finished (done or partial) run. */
  avgMinutes?: number;
  /** Since (ms): the first attempt in the report. */
  since?: number;
  /** The last attempts, newest first (up to 20). */
  recent: RelayRun[];
  /** The results by 3-hour band of the local day (0 = 00–03 … 7 = 21–24), always 8 bands. */
  byHour: RelayHourBand[];
}

/** The good-hours schedule as the card shows it. */
export interface GhostcliHours {
  /** Setting `goodHoursOnly`: false = it runs at every hour. */
  enabled: boolean;
  /** Where the allowed bands come from: the manual list, the learned bands, or everything (nothing learned yet). */
  source: "manual" | "learned" | "all";
  /** Per band (8): may GhostCLI start tasks in it now. */
  allowed: boolean[];
  /** Per band (8): what the stats say, whatever the schedule is. */
  verdicts: RelayHourVerdict[];
  /** The manual list as saved (empty: none). */
  manual: number[];
  /** Set while the current band is not allowed: when the next allowed band starts (ms). */
  waitingUntil?: number;
}

/** One 3-hour band of the user's local day in the relay report: how the probes and the runs in it ended. */
export interface RelayHourBand {
  /** The band's index, 0 (00–03) to 7 (21–24). */
  band: number;
  /** Small availability checks in the band, and how many answered. */
  probes: number;
  probesOk: number;
  /** Task runs in the band (`done` or `partial` count as ok). */
  runs: number;
  ok: number;
}

/**
 * The 3-hour band (0–7) a time falls in, on the local day of a fixed timezone offset. No host timezone is read, so the
 * result is the same on every machine.
 *
 * @param at - When it happened (ms).
 * @param tzOffsetMinutes - The timezone offset as `Date.getTimezoneOffset()` returns it: minutes west of UTC (Israel
 *   in winter = -120).
 * @returns 0 for 00–03, up to 7 for 21–24, in that timezone.
 */
export function relayHourBand(at: number, tzOffsetMinutes: number): number {
  const h = new Date(at - tzOffsetMinutes * 60_000).getUTCHours();
  return Math.floor(h / 3);
}

/** What the stats say about a band: it works well, it works badly, or there is not enough to say. */
export type RelayHourVerdict = "good" | "weak" | "unknown";

/** Tries a band needs before it can be called good or weak (runs, or {@link WEAK_PROBES} probes when it has few runs). */
export const HOUR_MIN_TRIES = 3;
/** Probes a band without enough runs needs before it can be called weak. */
export const WEAK_PROBES = 8;
/** A band is weak below this success share, good from {@link GOOD_SHARE}. */
export const WEAK_SHARE = 0.3;
export const GOOD_SHARE = 0.5;
/** Per day, every count is multiplied by this, so old weeks weigh less (Roee, 29.11). */
export const HOUR_DECAY = 0.97;

/**
 * Whether a band works well, from its counts. The share is runs ok / runs when the band has at least
 * {@link HOUR_MIN_TRIES} runs, else probes answered / probes. Weak: at least 3 runs (or, with fewer runs, 8 probes)
 * and a share under 0.3. Good: at least 3 tries and a share of 0.5 or more. Anything else is unknown, and an unknown
 * band is allowed, so it keeps learning.
 *
 * @param b - The band's counts (may be fractional after the daily decay).
 */
export function relayHourVerdict(b: Pick<RelayHourBand, "probes" | "probesOk" | "runs" | "ok">): RelayHourVerdict {
  const byRuns = b.runs >= HOUR_MIN_TRIES;
  const n = byRuns ? b.runs : b.probes;
  if (n < HOUR_MIN_TRIES) return "unknown";
  const share = (byRuns ? b.ok : b.probesOk) / n;
  if (n >= (byRuns ? HOUR_MIN_TRIES : WEAK_PROBES) && share < WEAK_SHARE) return "weak";
  return share >= GOOD_SHARE ? "good" : "unknown";
}

/** Eight empty bands. */
export function emptyRelayHours(): RelayHourBand[] {
  return Array.from({ length: 8 }, (_, band) => ({ band, probes: 0, probesOk: 0, runs: 0, ok: 0 }));
}

/**
 * The durable per-band counts: the report's bands from the attempts the log still holds (the one-time migration).
 *
 * @param log - The attempts, oldest first.
 * @param tzOffsetMinutes - The PC's timezone offset (minutes west of UTC).
 */
export function relayHoursFromLog(log: readonly RelayRun[], tzOffsetMinutes: number): RelayHourBand[] {
  return relayReport(log, tzOffsetMinutes).byHour;
}

/**
 * Adds one finished attempt to the bands (returns new bands).
 *
 * @param bands - The 8 bands.
 * @param at - When it ended (ms).
 * @param tzOffsetMinutes - The PC's timezone offset (minutes west of UTC).
 * @param what - A probe (`probe`) or a task run, and whether it worked.
 */
export function addRelayHour(bands: readonly RelayHourBand[], at: number, tzOffsetMinutes: number, what: { probe: boolean; ok: boolean }): RelayHourBand[] {
  const i = relayHourBand(at, tzOffsetMinutes);
  return bands.map((b) => {
    if (b.band !== i) return b;
    return what.probe ? { ...b, probes: b.probes + 1, probesOk: b.probesOk + (what.ok ? 1 : 0) } : { ...b, runs: b.runs + 1, ok: b.ok + (what.ok ? 1 : 0) };
  });
}

/** Every count times {@link HOUR_DECAY} to the power of `days` (the slow forgetting, one step per day). */
export function decayRelayHours(bands: readonly RelayHourBand[], days = 1): RelayHourBand[] {
  const f = HOUR_DECAY ** Math.max(0, days);
  return bands.map((b) => ({ band: b.band, probes: b.probes * f, probesOk: b.probesOk * f, runs: b.runs * f, ok: b.ok * f }));
}

/**
 * Which bands GhostCLI may start tasks in. The manual list wins when it names any band; else the learned one (every
 * band that is not weak); when the stats call every band weak it falls back to all bands, so it can keep learning.
 *
 * @param bands - The durable stats.
 * @param manual - The manual list (0–7), if any.
 */
export function allowedRelayBands(bands: readonly RelayHourBand[], manual?: readonly number[]): { allowed: boolean[]; source: "manual" | "learned" | "all"; verdicts: RelayHourVerdict[] } {
  const verdicts = Array.from({ length: 8 }, (_, i) => (bands[i] ? relayHourVerdict(bands[i]!) : "unknown")) as RelayHourVerdict[];
  const picked = [...new Set((manual ?? []).filter((n) => Number.isInteger(n) && n >= 0 && n < 8))];
  if (picked.length) return { allowed: Array.from({ length: 8 }, (_, i) => picked.includes(i)), source: "manual", verdicts };
  const learned = verdicts.map((v) => v !== "weak");
  return learned.some(Boolean) ? { allowed: learned, source: verdicts.includes("weak") ? "learned" : "all", verdicts } : { allowed: learned.map(() => true), source: "all", verdicts };
}

/**
 * When the next allowed band starts, if the current one is not allowed.
 *
 * @param allowed - Per band, 8 entries.
 * @param at - Now (ms).
 * @param tzOffsetMinutes - The PC's timezone offset (minutes west of UTC).
 * @returns Undefined when the current band is allowed (or none is); else the band and its start (ms).
 */
export function nextAllowedBand(allowed: readonly boolean[], at: number, tzOffsetMinutes: number): { band: number; start: number } | undefined {
  const cur = relayHourBand(at, tzOffsetMinutes);
  if (allowed[cur] !== false || !allowed.some(Boolean)) return undefined;
  const BAND = 3 * 3_600_000;
  const intoBand = (((at - tzOffsetMinutes * 60_000) % BAND) + BAND) % BAND;
  for (let i = 1; i <= 8; i++) {
    const band = (cur + i) % 8;
    if (allowed[band]) return { band, start: at - intoBand + i * BAND };
  }
  return undefined;
}

/** The allowed bands as ranges for the card: [true at 4,5,6,7] gives "12–24"; neighbours join, "18–21, 03–06" otherwise. */
export function formatBandRanges(allowed: readonly boolean[]): string {
  const hh = (h: number) => String(h).padStart(2, "0");
  const out: string[] = [];
  for (let i = 0; i < 8; i++) {
    if (!allowed[i]) continue;
    let j = i;
    while (allowed[j + 1] && j < 7) j++;
    out.push(`${hh(i * 3)}–${hh((j + 1) * 3)}`);
    i = j;
  }
  return out.join(", ");
}

/** Relay task runs in a row that must fail before the 15-minute availability checks start again (Roee, 27.11). */
export const RELAY_FAILS_BEFORE_PROBE = 3;

/**
 * Whether the relay's small availability check should run (Roee, 27.11: GhostCLI answers reliably now, so stop
 * checking it all the time and check again only after it failed several times in a row). It runs when nothing is
 * known yet, while the last check said it does not answer (until it answers again), or after
 * {@link RELAY_FAILS_BEFORE_PROBE} task runs in a row ended failed or rate-limited.
 *
 * @param log - The attempts, oldest first.
 * @param health - The last check, if any.
 * @returns True when a check should run (the caller still spaces checks 15 minutes apart).
 */
export function relayNeedsProbe(log: readonly RelayRun[], health: { ok: boolean; at: number } | undefined): boolean {
  if (!health || !health.ok) return true;
  const runs = log.filter((r) => r.status !== "probe-ok" && r.status !== "probe-failed" && r.at > health.at);
  const tail = runs.slice(-RELAY_FAILS_BEFORE_PROBE);
  return tail.length === RELAY_FAILS_BEFORE_PROBE && tail.every((r) => r.status === "failed" || r.status === "rate-limited");
}

/**
 * Each task once, by its best outcome across its attempts (see `RelayReport.byTask`).
 *
 * @param runs - The attempts (check messages are skipped).
 * @returns The per-task counts.
 */
export function relayTaskOutcomes(runs: readonly RelayRun[]): NonNullable<RelayReport["byTask"]> {
  const by = new Map<string, RelayRun[]>();
  for (const r of runs) {
    if (r.status === "probe-ok" || r.status === "probe-failed") continue;
    const list = by.get(r.id);
    if (list) list.push(r);
    else by.set(r.id, [r]);
  }
  const out = { tasks: by.size, done: 0, failed: 0, stopped: 0, server: 0, limited: 0, handedOff: 0 };
  for (const list of by.values()) {
    if (list.some((r) => r.status === "done" || r.status === "partial")) out.done++;
    else if (list.some((r) => !!r.why && r.why !== "server")) out.stopped++;
    else if (list.some((r) => (r.status === "failed" || r.status === "declined") && !r.why)) out.failed++;
    else if (list.some((r) => r.why === "server")) out.server++;
    else if (list.some((r) => r.status === "handed-off")) out.handedOff++;
    else out.limited++;
  }
  return out;
}

/**
 * GhostCLI's success in percent, by task: done ÷ (done + failed + server + limited); KesherAI's stops do not count.
 *
 * @param b - The per-task counts.
 * @returns The percent, or undefined when no task ended either way on GhostCLI's side.
 */
export function relaySuccessPct(b: NonNullable<RelayReport["byTask"]>): number | undefined {
  const n = b.done + b.failed + b.server + b.limited;
  return n ? Math.round((b.done / n) * 100) : undefined;
}

/**
 * Sums one day of relay attempts (check messages already left out).
 *
 * @param runs - The day's attempts.
 * @returns Attempts by outcome, failures on GhostCLI's side only, and the tasks once each.
 */
export function relayDay(runs: readonly RelayRun[]): RelayDay {
  const failedish = (r: RelayRun) => r.status === "failed" || r.status === "declined";
  const byTask = relayTaskOutcomes(runs);
  const pct = relaySuccessPct(byTask);
  return {
    runs: runs.length,
    done: runs.filter((r) => r.status === "done").length,
    partial: runs.filter((r) => r.status === "partial").length,
    failed: runs.filter((r) => failedish(r) && (!r.why || r.why === "server")).length,
    stopped: runs.filter((r) => failedish(r) && !!r.why && r.why !== "server").length,
    rateLimited: runs.filter((r) => r.status === "rate-limited").length,
    byTask,
    ...(pct !== undefined ? { successPct: pct } : {}),
  };
}

/**
 * Sums relay attempts into the trial report.
 *
 * @param log - The attempts, oldest first.
 * @param tzOffsetMinutes - The viewer's timezone offset (minutes west of UTC, as `Date.getTimezoneOffset()`), for the
 *   results by hour band; omitted = the host's own offset.
 * @param dayStart - When today began (ms): the report then also holds `today`.
 * @returns The report.
 */
export function relayReport(log: readonly RelayRun[], tzOffsetMinutes = new Date().getTimezoneOffset(), dayStart?: number): RelayReport {
  const probes = log.filter((r) => r.status === "probe-ok" || r.status === "probe-failed");
  const tasks = log.filter((r) => r.status !== "probe-ok" && r.status !== "probe-failed");
  const finished = tasks.filter((r) => r.status === "done" || r.status === "partial");
  const limited = tasks.filter((r) => r.status === "rate-limited");
  const byHour: RelayHourBand[] = Array.from({ length: 8 }, (_, band) => ({ band, probes: 0, probesOk: 0, runs: 0, ok: 0 }));
  for (const r of log) {
    const b = byHour[relayHourBand(r.at, tzOffsetMinutes)]!;
    if (r.status === "probe-ok" || r.status === "probe-failed") {
      b.probes++;
      if (r.status === "probe-ok") b.probesOk++;
    } else {
      b.runs++;
      if (r.status === "done" || r.status === "partial") b.ok++;
    }
  }
  const byTask = relayTaskOutcomes(tasks);
  const todays = dayStart === undefined ? [] : tasks.filter((r) => r.at >= dayStart);
  return {
    probes: probes.length,
    probesOk: probes.filter((r) => r.status === "probe-ok").length,
    runs: tasks.length,
    done: tasks.filter((r) => r.status === "done").length,
    partial: tasks.filter((r) => r.status === "partial").length,
    failed: tasks.filter((r) => (r.status === "failed" || r.status === "declined") && !r.why).length,
    handedOff: tasks.filter((r) => r.status === "handed-off").length,
    stopped: tasks.filter((r) => (r.status === "failed" || r.status === "declined") && !!r.why && r.why !== "server").length,
    server: tasks.filter((r) => r.why === "server").length,
    rateLimited: limited.length,
    byTask,
    ...(byTask.done + byTask.failed ? { taskSuccessPct: Math.round((byTask.done / (byTask.done + byTask.failed)) * 100) } : {}),
    ...(relaySuccessPct(byTask) !== undefined ? { taskSuccessPctAll: relaySuccessPct(byTask) } : {}),
    ...(limited.length ? { lastRateLimitAt: limited[limited.length - 1]!.at } : {}),
    ...(finished.length ? { avgMinutes: Math.round(finished.reduce((n, r) => n + r.ms, 0) / finished.length / 6_000) / 10 } : {}),
    ...(tasks.length ? { since: tasks[0]!.at } : {}),
    recent: tasks.slice(-20).reverse(),
    byHour,
    ...(dayStart !== undefined && todays.length ? { today: relayDay(todays) } : {}),
  };
}

/** The Batch API's numbers for the inbox state and the quota card. */
export interface InboxBatchView {
  /** Batches sent and not collected yet. */
  open: number;
  /** Tasks in them. */
  tasks: number;
  /** Tokens (input + output) answered through batches so far. */
  batchTokens: number;
  /** The estimated saving so far (USD): those tokens at the normal price minus the batch price. */
  batchSavedUsd: number;
}

/** `GET /api/task-inbox`: the queue and its state. */
export interface InboxState {
  settings: InboxSettings;
  /** The project's own checks (project-check.ts), used while `settings.baseCheck` is unset; empty: none found. */
  detectedCheck?: string;
  today: { date: string; used: number };
  tasks: InboxTaskView[];
  /** The numbers on the page's tabs and category chips (inbox-counts.ts); added by the light payload. */
  counts?: InboxCounts;
  busy: InboxBusy;
  lastFetch?: number;
  lastError?: string;
  /** The plan's quota ran out: Antigravity can run again after this time. */
  quota?: { until: number; taskId?: string; estimated: boolean };
  /** The owner's remembered tiers for kinds of steps (step-tiers.ts), newest last. */
  stepRules?: import("./step-tiers.js").StepRule[];
  /** Providers inside a remembered usage limit (limit-fallback.ts), soonest reset first; empty or absent: none. */
  limits?: Array<{ provider: string; name: string; kind: "rate" | "quota" | "session"; until: number; estimated: boolean }>;
  /** The page runs on this computer itself (Run starts at once); elsewhere Run answers the PC's ask. */
  runHere: boolean;
  /** The project's folder name (never its full path), for the ask card. */
  project?: string;
  /** The models Antigravity offered in its last session (inbox-models.ts); empty before it was asked once. */
  models?: InboxModel[];
  /** OpenCode Go now: its connection is set up with a key, today's count, and its limit's end when it answered 429. */
  opencode?: OpencodeState;
  /** GhostCLI now: its connection, today's count, its models and cooldowns (its own executor). */
  ghostcli?: GhostcliState;
  /** Gemini code now: its key, today's count and its cooldown. */
  geminiCode?: GeminiCodeState;
  /** Gemini chat now: today's count and the tasks offered to it. */
  geminiChat?: GeminiChatState;
  /** The relay's trial report (GhostCLI), once it ran a task. */
  relay?: RelayReport;
  /** Antigravity's quota as read on the PC (antigravity-quota.ts), when Antigravity runs. */
  agQuota?: AntigravityQuota;
  /** Why the last reading found nothing (Antigravity closed, no port, another answer shape). */
  agQuotaWhy?: string;
  /** Claude Code on this PC: installed, signed in, its quota reading and whether a task may start. */
  claude?: ClaudeState;
  /** OpenAI Codex CLI on this PC: installed, signed in, today's count, its limit and its trial report (absent: no Codex support). */
  codex?: CodexState;
  /** The connected free services (OpenRouter, Z.ai, Mistral, NVIDIA, ...) that take S tasks after Beam Free. */
  free?: FreeProviderState[];
  /**
   * The work loop (Settings › Task inbox › Keep the work loop running): running, paused until Antigravity can work
   * again (its quota, every model's quota, or today's cap: `until` in ms), or off.
   */
  loop?: { state: "running" | "paused" | "off"; until?: number; why?: "quota" | "models" | "cap" };
  /** Autonomous work hours now: `open` false means nothing autonomous starts until `resumeAt` (local `HH:MM`). Absent: the setting is off. */
  window?: { open: boolean; resumeAt?: string };
  /** Batch API (core batch-runner.ts): batches still open, tokens sent in batches and the estimated saving (USD) against the normal price. */
  batch?: InboxBatchView;
  /** The last worktree cleanup (worktree-cleanup.ts): when, how many went and why; the phone shows it too. */
  cleanup?: { at: number; removed: number; merged: number; empty: number; duplicate: number; kept: number };
  /** The automatic cleanup has paused itself after drive errors; it resumes by itself. */
  cleanupPaused?: boolean;
}

/** The task fields the summary list leaves out that {@link InboxTaskView} otherwise always has (core inbox-light.ts `SUMMARY_DROP`). */
export type InboxSummaryDropped = "allowedPaths" | "forbiddenPaths" | "check";

/**
 * A task as `GET /api/task-inbox?fields=summary` carries it (2026-12-07): no allowed/forbidden paths and no check, so
 * the type makes them optional and the compiler flags any row or chip that reads them without a fallback (the
 * 0.6.588 crash was `check.trim()` on a summary task). The task page reads the whole task from `/tasks/:id`.
 */
export type InboxTaskSummary = Omit<InboxTaskView, InboxSummaryDropped> & Partial<Pick<InboxTaskView, InboxSummaryDropped>> & {
  /** The number of the Gemini research made for this task (`KesherAI#<n>`). */
  researchNo?: number;
};

/** `GET /api/task-inbox?fields=summary`: the state with {@link InboxTaskSummary} tasks. */
export interface InboxSummaryState extends Omit<InboxState, "tasks"> {
  tasks: InboxTaskSummary[];
  /** Gemini reader prompts that have no inbox task, listed with the tasks (waiting, running, and the newest done). */
  research?: InboxResearchRow[];
  /** Measured time estimates (core task-eta.ts): per open task, and the time left per category. An older PC sends none. */
  eta?: InboxEta;
}

/** The time estimates the task list carries. */
export interface InboxEta {
  tasks: Record<string, { estMinutes: number; etaAt: number }>;
  categories: CategoryEstimate[];
  /** Every category's whole remaining work: open tasks and work-list items with no task (work-estimate.ts). */
  rollup?: WorkRollup;
  /** What a typed deadline is planned from (eta-plan.ts `planForDeadline`). */
  plan?: PlanData;
}

/** Where a Gemini research stands in the task lists: not sent yet, sent (or scheduled), report saved. */
export type InboxResearchState = "waiting" | "running" | "done" | "failed";

/** One Gemini research prompt as a row of a task list. */
export interface InboxResearchRow {
  /** `research-<n>`. */
  id: string;
  /** The research number (`KesherAI#<n>`). */
  n: number;
  /** The title with its number first ("#12 topic"). */
  title: string;
  state: InboxResearchState;
  /** For a failed row: why the last reading failed. */
  failure?: string;
  deep: boolean;
  /** When the prompt was made (ms). */
  at: number;
  /** When its report came back (ms). */
  doneAt?: number;
  /** The Gemini chat it ran in (its title), once it has one. */
  chat?: string;
  /** The saved report's id (`#/research/<id>`), once KesherAI has it. */
  report?: string;
}

/** One connected free service for the settings card: today's requests (its own count when it answered, else counted here). */
export interface FreeProviderState {
  /** The connection id (`openrouter`, `zai`, ...). */
  id: string;
  name: string;
  /** Free requests used today (UTC), failed attempts included. */
  used: number;
  /** The day's limit when the service states one (OpenRouter: 50). */
  limit?: number;
  /** Out until this time (ms since epoch): the day's limit, a 402, or a 429. */
  until?: number;
  /** Its free tier may train on prompts: used only when `freeTrainingOk` is on. */
  trainsOnData: boolean;
}

/** OpenCode Go's state for the settings card and the queue. */
export interface OpencodeState {
  /** The `opencode-go` connection exists and has a key. */
  ready: boolean;
  /** Tasks started today. */
  used: number;
  /** Its plan's limit was reached: no task starts before this (ms since epoch). */
  until?: number;
  /** Models cooling down after a 429: model id → when it is free again (ms since epoch). Only those still cooling. */
  cooldowns?: Record<string, number>;
  /** The models its connection lists (`opencode-go/<model>`), for the pickers; empty when it could not be asked. */
  models: string[];
}

/** What the PC answers (HTTP 409) when Run is pressed on an Antigravity task while another one runs. */
export const BUSY_RUN_TEXT = { he: "משימה רצה, אין להריץ עד שתסתיים", en: "A task is running; do not run another until it ends" } as const;

/** One Antigravity model's quota as Antigravity's local language server reports it (antigravity-quota.ts). */
export interface AntigravityModelQuota {
  name: string;
  /** What is left, 0..1 (0 = used up). */
  left: number;
  /** When it fills again (ms since epoch), when the answer says. */
  resetAt?: number;
}

/** Antigravity's quota, read on the PC (read-only, every few minutes while Antigravity runs). */
export interface AntigravityQuota {
  at: number;
  models: AntigravityModelQuota[];
}

/** An Antigravity reading without a reset time is trusted this long (ms). */
export const AG_READING_TRUST_MS = 6 * 3600_000;

/**
 * Whether an Antigravity quota reading is too old to say anything (r-20261227-166): its own reset time has passed (all
 * of them, when it gives some), or it has none and is older than 6 hours, or an Antigravity run ended well after it.
 *
 * @param q - The reading.
 * @param now - The clock (ms).
 * @param okAt - When the last successful Antigravity run ended (ms), when known.
 * @returns True when the reading must not show as "out" nor stop a start.
 */
export function antigravityReadingStale(q: AntigravityQuota, now: number, okAt?: number): boolean {
  if (okAt !== undefined && okAt > q.at) return true;
  const resets = q.models.map((m) => m.resetAt).filter((r): r is number => typeof r === "number" && r > 0);
  return resets.length ? Math.max(...resets) <= now : now - q.at > AG_READING_TRUST_MS;
}

/** When the last Antigravity task ended well (ms), from the inbox's tasks. */
export function lastAntigravityOkAt(tasks: ReadonlyArray<{ runBy?: string; status: string; endedAt?: number }>): number | undefined {
  let at: number | undefined;
  for (const t of tasks) if (t.runBy === "antigravity" && t.status === "done" && t.endedAt && (at === undefined || t.endedAt > at)) at = t.endedAt;
  return at;
}

/** A short summary for a line: the best model's share left and, when all are used up, the earliest reset. */
export function antigravityQuotaSummary(q: AntigravityQuota): { left: number; resetAt?: number } {
  const left = Math.max(0, ...q.models.map((m) => m.left));
  const resets = q.models.filter((m) => m.left <= 0 && m.resetAt).map((m) => m.resetAt!);
  return { left, ...(left <= 0 && resets.length ? { resetAt: Math.min(...resets) } : {}) };
}
