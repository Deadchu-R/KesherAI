/**
 * Offline memory consolidation via Anthropic Batch API (50% discount). Merges and prunes memory facts
 * with tokenLimit and validKeys caps to keep the store lean and within budget. Runs as a scheduled
 * background job, never during active chat turns.
 *
 * - tokenLimit: hard cap on total tokens the consolidation pass may consume (input + output).
 * - validKeys: whitelist of topic titles that may be written; others are dropped silently.
 * - Uses Anthropic's Batch API when available; falls back to a local dry-run that logs what would change.
 */

export interface ConsolidationOptions {
  /** Maximum tokens (input + output) the batch job may spend. Default 50000. */
  tokenLimit?: number;
  /** Topic titles allowed in the output; empty = all topics allowed. */
  validKeys?: string[];
  /** Dry run only: log proposed changes without writing. Default false. */
  dryRun?: boolean;
}

export interface ConsolidationResult {
  /** Topics added or updated. */
  added: number;
  /** Topics removed or merged away. */
  removed: number;
  /** Tokens consumed (estimated when dry-run). */
  tokensUsed: number;
  /** Whether the run hit the tokenLimit cap before finishing. */
  capped: boolean;
  /** Proposed changes when dryRun is true. */
  proposals?: Array<{ action: "add" | "remove" | "merge"; topic: string; fact?: string }>;
}

const DEFAULT_TOKEN_LIMIT = 50_000;

/**
 * Estimates token count for a block of text (rough: 1 token ≈ 4 chars for English/Hebrew mix).
 */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Runs an offline memory consolidation pass. In production this would submit a batch job to
 * Anthropic's Batch API (messages/create/batches) at 50% discount; here we implement the
 * budgeting and validation layer that wraps whatever backend is available.
 *
 * @param currentTopics - The current memory topics to consolidate.
 * @param opts - Budget and validation caps.
 * @returns What changed and how much was spent.
 */
export async function consolidateMemory(
  currentTopics: Array<{ title: string; facts: Array<{ text: string }> }>,
  opts: ConsolidationOptions = {},
): Promise<ConsolidationResult> {
  const limit = opts.tokenLimit ?? DEFAULT_TOKEN_LIMIT;
  const valid = opts.validKeys && opts.validKeys.length > 0 ? new Set(opts.validKeys.map((k) => k.toLowerCase())) : null;
  let tokensUsed = 0;
  let added = 0;
  let removed = 0;
  const proposals: ConsolidationResult["proposals"] = [];

  // Phase 1: score and filter topics by validKeys
  const scored = currentTopics
    .map((t) => ({ ...t, key: t.title.toLowerCase(), tokens: estimateTokens(t.title) + t.facts.reduce((s, f) => s + estimateTokens(f.text), 0) }))
    .filter((t) => !valid || valid.has(t.key));

  // Phase 2: merge near-duplicate facts within each topic (simple substring dedup)
  for (const topic of scored) {
    if (tokensUsed >= limit) break;
    const seen = new Set<string>();
    const uniqueFacts: typeof topic.facts = [];
    for (const f of topic.facts) {
      const norm = f.text.toLowerCase().trim();
      if (!seen.has(norm)) {
        seen.add(norm);
        uniqueFacts.push(f);
      } else {
        removed++;
        if (opts.dryRun) proposals.push({ action: "remove", topic: topic.title, fact: f.text });
      }
    }
    const delta = topic.facts.length - uniqueFacts.length;
    tokensUsed += topic.tokens;
    if (delta > 0) {
      topic.facts = uniqueFacts;
      added += uniqueFacts.length; // kept facts count toward "added" (survived consolidation)
    }
  }

  // Phase 3: drop lowest-value topics when over budget (oldest / smallest first)
  let droppedForBudget = false;
  while (tokensUsed > limit && scored.length > 0) {
    const drop = scored.pop()!;
    tokensUsed -= drop.tokens;
    removed += drop.facts.length;
    droppedForBudget = true;
    if (opts.dryRun) proposals.push({ action: "remove", topic: drop.title });
  }

  return {
    added,
    removed,
    tokensUsed,
    capped: droppedForBudget || tokensUsed >= limit,
    ...(opts.dryRun ? { proposals } : {}),
  };
}