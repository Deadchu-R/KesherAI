/**
 * The three permission tiers of a task agent's steps (WORK_LIST 0b, the Task Inbox approval cards): a kind of step is
 * "always" allowed, "ask" (needs approval, the default), or "blocked". The hard rules of inbox-policy.ts (payments,
 * secret files, outside the worktree, git history, installs...) come first and are never changed by a tier; a tier
 * only decides the steps the policy itself is unsure about. Shared by the core (which applies the rules) and the
 * interface (the card, the permissions list and the chat surface).
 */

/** Always-allow, Needs-approval (the default), Blocked. */
export type StepTier = "always" | "ask" | "blocked";

/** A kind of step the owner decided about with "Always allow this kind" or "Block this kind". */
export interface StepRule {
  /** The step's kind as {@link stepRuleKey} (core) wrote it: `cmd:node script.js`, `edit:docs/`. */
  key: string;
  /** Only the two decided tiers are stored; "ask" is the absence of a rule. */
  tier: "always" | "blocked";
  /** When the owner decided (ms since epoch). */
  at: number;
}

/** At most this many rules are kept (the newest win), so the list stays short enough to read on a phone. */
export const STEP_RULES_MAX = 40;

/** The longest key a rule may have. */
export const STEP_RULE_KEY_MAX = 120;

/**
 * The tier a policy verdict stands for: allow is Always-allow, ask is Needs-approval, deny is Blocked.
 *
 * @param verdict - The verdict of the policy.
 */
export function tierOfVerdict(verdict: "allow" | "ask" | "deny"): StepTier {
  return verdict === "allow" ? "always" : verdict === "deny" ? "blocked" : "ask";
}

/**
 * Adds or replaces a rule (same key), keeping the newest {@link STEP_RULES_MAX}.
 *
 * @param rules - The rules so far.
 * @param rule - The new rule.
 * @returns A new list.
 */
export function withStepRule(rules: readonly StepRule[] | undefined, rule: StepRule): StepRule[] {
  return [...(rules ?? []).filter((r) => r.key !== rule.key), rule].slice(-STEP_RULES_MAX);
}

/**
 * Reads the rules from stored data: only well formed ones, no duplicate keys, at most {@link STEP_RULES_MAX}.
 *
 * @param raw - Whatever was stored.
 */
export function stepRulesOf(raw: unknown): StepRule[] {
  if (!Array.isArray(raw)) return [];
  const out = new Map<string, StepRule>();
  for (const r of raw as Array<Partial<StepRule> | null>) {
    if (!r || typeof r.key !== "string" || !r.key || r.key.length > STEP_RULE_KEY_MAX) continue;
    if (r.tier !== "always" && r.tier !== "blocked") continue;
    out.set(r.key, { key: r.key, tier: r.tier, at: Number.isFinite(r.at) ? (r.at as number) : 0 });
  }
  return [...out.values()].slice(-STEP_RULES_MAX);
}

/** The longest command the owner may put in place of an asked step ("Edit" on the approval card). */
export const STEP_EDIT_MAX = 200;

/**
 * Cleans the owner's edit of an asked command step: one line (no line breaks or other control characters), spaces
 * collapsed, at most {@link STEP_EDIT_MAX} characters. The core still runs the cleaned text through the same policy
 * and tiers as the agent's own step, so an edit never gets past a hard rule or a Blocked kind.
 *
 * @param raw - What the owner wrote.
 * @returns The command, or undefined when it is empty, too long or not one line.
 */
export function cleanStepEdit(raw: unknown): string | undefined {
  if (typeof raw !== "string" || [...raw].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return undefined;
  const s = raw.replace(/ {2,}/g, " ").trim();
  return s && s.length <= STEP_EDIT_MAX ? s : undefined;
}
