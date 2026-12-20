import { inAutonomousWindow } from "./autonomous-hours.js";

/** One queued task as the batch planner sees it. */
export interface BatchCandidate {
  id: string;
  /** What the job is: "research", "design", "classify", "code", "chat" ... */
  kind: string;
  /** The provider the job would use ("anthropic", "gemini", "openai", ...). */
  provider: string;
  /** True when somebody is waiting for the answer now. */
  urgent?: boolean;
  /** True when the job needs tools (files, shell, browser, multi-step loop). */
  needsTools?: boolean;
  /** True when the prompt holds private or sensitive content. */
  sensitive?: boolean;
  /** Rough prompt size in characters (for the group size limits). */
  chars?: number;
}

/** Why an item was not put in a batch. */
export type BatchSkipReason = "urgent" | "tools" | "sensitive" | "kind" | "provider" | "window";

/** A group of items that go to one provider's batch endpoint together. */
export interface BatchGroup {
  provider: string;
  ids: string[];
  chars: number;
}

/** The planner's answer. */
export interface BatchPlan {
  groups: BatchGroup[];
  skipped: { id: string; reason: BatchSkipReason }[];
}

/** Planner options; all optional. */
export interface BatchPlanOptions {
  /** The night-window setting (see `inAutonomousWindow`); missing = always inside. */
  window?: unknown;
  /** The clock; default now. */
  now?: Date | number;
  /** Kinds that may be batched. */
  kinds?: readonly string[];
  /** Providers that have a batch endpoint, with the cost factor (informational only). */
  providers?: readonly string[];
  /** Most items per group. */
  maxItems?: number;
  /** Most characters per group. */
  maxChars?: number;
}

/** Kinds that need no tools and no waiting: night research, bulk design orders, classification. */
export const BATCH_JOB_KINDS: readonly string[] = ["research", "design", "classify"];
/** Providers with a batch endpoint (about half price, results within 24 h). */
export const BATCH_API_PROVIDERS: readonly string[] = ["anthropic", "gemini", "openai"];

/**
 * Decides which queued tasks may go through a provider's batch API (about 50% cheaper, results later) and groups them.
 * An item is eligible when it is not urgent, needs no tools, holds no sensitive content, its kind and provider are
 * batchable, and the clock is inside the night window. Pure: no network, no clock unless `now` is missing.
 * @param items the queued tasks.
 * @param opts window, kinds, providers and group limits.
 * @returns the groups (one provider each, in input order) and the skipped items with a reason.
 */
export function planBatch(items: readonly BatchCandidate[], opts: BatchPlanOptions = {}): BatchPlan {
  const kinds = opts.kinds ?? BATCH_JOB_KINDS;
  const providers = opts.providers ?? BATCH_API_PROVIDERS;
  const maxItems = Math.max(1, Math.floor(opts.maxItems ?? 100));
  const maxChars = Math.max(1, Math.floor(opts.maxChars ?? 400_000));
  const inside = inAutonomousWindow(opts.now ?? Date.now(), opts.window);
  const plan: BatchPlan = { groups: [], skipped: [] };
  const open = new Map<string, BatchGroup>();
  for (const it of items) {
    const reason: BatchSkipReason | null = it.urgent ? "urgent"
      : it.sensitive ? "sensitive"
      : it.needsTools ? "tools"
      : !kinds.includes(it.kind) ? "kind"
      : !providers.includes(it.provider) ? "provider"
      : !inside ? "window"
      : null;
    if (reason) { plan.skipped.push({ id: it.id, reason }); continue; }
    const chars = Math.max(0, it.chars ?? 0);
    let g = open.get(it.provider);
    if (!g || g.ids.length >= maxItems || (g.ids.length > 0 && g.chars + chars > maxChars)) {
      g = { provider: it.provider, ids: [], chars: 0 };
      open.set(it.provider, g);
      plan.groups.push(g);
    }
    g.ids.push(it.id);
    g.chars += chars;
  }
  return plan;
}
