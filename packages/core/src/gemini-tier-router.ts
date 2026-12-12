/**
 * Unified per-project token-bucket queue and three-tier model router for Gemini free-tier code tasks.
 *
 * Background workers (gemini-code, gemini-chat, research) share one local per-project RPM/TPM queue.
 * Tasks are routed by kind:
 *   - Triage / routine → gemini-3.5-flash-lite (or gemini-decision-1 when available)
 *   - Edits / code generation → gemini-4-hydrogen
 *   - RPD exhaustion fallback → gemini-3.8-flash → gemini-3.6-flash
 *
 * The token bucket tracks requests-per-minute (RPM), tokens-per-minute (TPM) and requests-per-day (RPD)
 * per project (keyed by worktree path hash). When a tier hits its limit the router fails over to the
 * next tier in the chain; when all tiers are exhausted it returns a block reason with the earliest reset.
 *
 * This module is pure logic with no side effects; the inbox-runner injects `now()` and persists state
 * through the existing `saved.geminiCode` day record.
 */

/** A Gemini model id in KesherAI's `gemini/<name>` form. */
export type GeminiModelId = string;

/** Routing tier: what kind of work a task is. */
export type GeminiTier = "triage" | "edit" | "fallback";

/** Per-tier model chain: primary first, then failovers in order. */
export interface GeminiTierChain {
  /** The preferred model for this tier. */
  primary: GeminiModelId;
  /** Models to try when the primary (or a previous fallback) is rate-limited or exhausted. */
  fallbacks: readonly GeminiModelId[];
}

/** The three-tier configuration. */
export interface GeminiTierConfig {
  triage: GeminiTierChain;
  edit: GeminiTierChain;
  /** Shared fallback chain used when a tier's own chain is exhausted. */
  sharedFallback: readonly GeminiModelId[];
}

/** Default tier config matching the acceptance criteria (Dec 2026 free-tier models). */
export const GEMINI_TIER_DEFAULTS: GeminiTierConfig = {
  triage: {
    primary: "gemini/gemini-3.5-flash-lite",
    fallbacks: ["gemini/gemini-decision-1"],
  },
  edit: {
    primary: "gemini/gemini-4-hydrogen",
    fallbacks: [],
  },
  sharedFallback: ["gemini/gemini-3.8-flash", "gemini/gemini-3.6-flash"],
};

/** Free-tier limits per model (Dec 2026 AI Studio research). TPM is input+output estimate. */
export interface GeminiModelLimits {
  rpm: number;
  rpd: number;
  tpm: number;
}

/** Known free-tier limits; unknown models get conservative defaults. */
export const GEMINI_MODEL_LIMITS: Record<string, GeminiModelLimits> = {
  "gemini/gemini-4-hydrogen": { rpm: 15, rpd: 1_500, tpm: 1_000_000 },
  "gemini/gemini-3.8-flash": { rpm: 30, rpd: 3_000, tpm: 2_000_000 },
  "gemini/gemini-3.6-flash": { rpm: 30, rpd: 3_000, tpm: 2_000_000 },
  "gemini/gemini-3.5-flash-lite": { rpm: 60, rpd: 6_000, tpm: 4_000_000 },
  "gemini/gemini-decision-1": { rpm: 60, rpd: 6_000, tpm: 4_000_000 },
  // Legacy / fallback defaults
  "gemini/gemini-2.5-flash": { rpm: 30, rpd: 3_000, tpm: 2_000_000 },
  "gemini/gemini-2.5-flash-lite": { rpm: 60, rpd: 6_000, tpm: 4_000_000 },
};

const DEFAULT_LIMITS: GeminiModelLimits = { rpm: 15, rpd: 1_500, tpm: 1_000_000 };

/** Limits for a model id, falling back to conservative defaults. */
export function geminiLimitsFor(model: GeminiModelId): GeminiModelLimits {
  return GEMINI_MODEL_LIMITS[model] ?? DEFAULT_LIMITS;
}

/** Token bucket state for one project, persisted inside the day record. */
export interface GeminiProjectBucket {
  /** Requests taken in the current minute window (resets when `minuteStart` rolls). */
  rpmUsed: number;
  /** Start of the current RPM window (ms epoch). */
  minuteStart: number;
  /** Tokens consumed in the current minute window. */
  tpmUsed: number;
  /** Requests taken today (UTC date key). Resets when the date changes. */
  rpdUsed: number;
  /** The UTC date (YYYY-MM-DD) this rpd counter belongs to. */
  rpdDate: string;
}

/** A pick from the router: which model to call, or why none is available. */
export interface GeminiRoutePick {
  ok: true;
  model: GeminiModelId;
  tier: GeminiTier;
  /** True when the pick came from a fallback rather than the tier's primary. */
  isFallback: boolean;
}

export interface GeminiRouteBlock {
  ok: false;
  /** Human-readable reason (shown in the task card). */
  reason: string;
  /** Earliest ms when any tier might be available again. */
  retryAt?: number;
}

export type GeminiRouteResult = GeminiRoutePick | GeminiRouteBlock;

/** Input for classifying a task into a tier. */
export interface GeminiTaskKind {
  /** Task size from the inbox spec. */
  size?: "S" | "M" | "L";
  /** Explicit kind tag when the caller knows. */
  kind?: "triage" | "edit" | "research" | "code";
  /** Whether the task is a diff-producing code edit. */
  isEdit?: boolean;
  /** Whether the task is a small decision / classification / routing call. */
  isDecision?: boolean;
}

/**
 * Classifies a task into a routing tier.
 *
 * - Decision / triage / research / size-S non-edit → `triage`
 * - Edit / code generation / size-M/L code → `edit`
 * - Everything else → `triage` (cheapest safe default)
 */
export function classifyGeminiTier(task: GeminiTaskKind): GeminiTier {
  if (task.isDecision || task.kind === "triage") return "triage";
  if (task.isEdit || task.kind === "edit" || task.kind === "code") return "edit";
  if (task.kind === "research") return "triage";
  if (task.size === "L") return "edit";
  return "triage";
}

/** Dependencies injected into the router (no globals). */
export interface GeminiRouterDeps {
  now(): number;
  /** Today's UTC date as YYYY-MM-DD. */
  todayUtc(): string;
}

/**
 * Picks the next model for a project + tier, respecting RPM/TPM/RPD and failing over through the
 * tier's chain then the shared fallback. Returns a block when every candidate is exhausted.
 *
 * The bucket is mutated in place so the caller can persist it after a successful pick.
 */
export function pickGeminiModel(
  bucket: GeminiProjectBucket,
  tier: GeminiTier,
  config: GeminiTierConfig,
  deps: GeminiRouterDeps,
  estimatedTokens = 4_000,
): GeminiRouteResult {
  const now = deps.now();
  const today = deps.todayUtc();

  // Roll windows
  if (bucket.rpdDate !== today) {
    bucket.rpdDate = today;
    bucket.rpdUsed = 0;
  }
  if (now - bucket.minuteStart >= 60_000) {
    bucket.minuteStart = now;
    bucket.rpmUsed = 0;
    bucket.tpmUsed = 0;
  }

  const chain = tierChainFor(tier, config);
  for (let i = 0; i < chain.length; i++) {
    const model = chain[i]!;
    const limits = geminiLimitsFor(model);
    const isFallback = i > 0 || tier === "fallback";

    if (bucket.rpmUsed >= limits.rpm) continue;
    if (bucket.tpmUsed + estimatedTokens > limits.tpm) continue;
    if (bucket.rpdUsed >= limits.rpd) continue;

    return { ok: true, model, tier, isFallback };
  }

  // All candidates exhausted: compute earliest retry
  let retryAt: number | undefined;
  for (const model of chain) {
    const limits = geminiLimitsFor(model);
    if (bucket.rpmUsed >= limits.rpm) retryAt = minMaybe(retryAt, bucket.minuteStart + 60_000);
    if (bucket.rpdUsed >= limits.rpd) retryAt = minMaybe(retryAt, nextUtcMidnightFrom(now));
  }

  return {
    ok: false,
    reason: `Gemini ${tier} tier exhausted (RPM ${bucket.rpmUsed}, RPD ${bucket.rpdUsed}); retry after ${retryAt ? new Date(retryAt).toISOString() : "later"}.`,
    retryAt,
  };
}

/** Records a successful call against the bucket (call AFTER the provider accepted). */
export function consumeGeminiBucket(bucket: GeminiProjectBucket, tokens: number, deps: GeminiRouterDeps): void {
  const now = deps.now();
  const today = deps.todayUtc();
  if (bucket.rpdDate !== today) {
    bucket.rpdDate = today;
    bucket.rpdUsed = 0;
  }
  if (now - bucket.minuteStart >= 60_000) {
    bucket.minuteStart = now;
    bucket.rpmUsed = 0;
    bucket.tpmUsed = 0;
  }
  bucket.rpmUsed += 1;
  bucket.tpmUsed += tokens;
  bucket.rpdUsed += 1;
}

/** Builds the ordered candidate list for a tier: primary → tier fallbacks → shared fallback. */
function tierChainFor(tier: GeminiTier, config: GeminiTierConfig): readonly GeminiModelId[] {
  const base = tier === "edit" ? config.edit : tier === "triage" ? config.triage : config.triage;
  const tierFb = base.fallbacks ?? [];
  return [base.primary, ...tierFb, ...config.sharedFallback];
}

function minMaybe(a: number | undefined, b: number): number {
  return a === undefined ? b : Math.min(a, b);
}

function nextUtcMidnightFrom(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}