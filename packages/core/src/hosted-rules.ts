/**
 * What the app saves for a hosted chat's card answered "Always" or with a grant for a while: kesherd answers with the
 * rules (`keep`), and the settings file is the app's. Saved as the app's own approval route saves them.
 */
import { withGrant } from "./approval-grants.js";
import type { KesherConfig } from "./config.js";

type PermissionRule = KesherConfig["permissions"][number];

/** One thing to keep, as kesherd names it. */
export interface Kept {
  rule?: PermissionRule;
  grant?: { rule?: PermissionRule };
}

const same = (a: PermissionRule, b: PermissionRule) => a.tool === b.tool && a.scope === b.scope && a.conversationId === b.conversationId && a.modelId === b.modelId && a.command === b.command;

/**
 * The rules after keeping what an answer names: an "Always" rule replaces the same one, a grant the same grant, and
 * rules that ended are dropped.
 *
 * @param permissions - The rules now.
 * @param keep - kesherd's `keep`.
 * @param now - The time (ms).
 * @returns The new rules.
 */
export function withKept(permissions: PermissionRule[], keep: Kept[], now: number): PermissionRule[] {
  return keep.reduce((rules, kept) => {
    if (kept.grant?.rule) return withGrant(rules, kept.grant.rule, now);
    const rule = kept.rule;
    return rule ? [...rules.filter((r) => !same(r, rule) && !(r.until && Date.parse(r.until) <= now)), rule] : rules;
  }, permissions);
}
