/**
 * AntigravityPolicy: the router rule for consumer Antigravity (`agy acp`) runs. Its terms and ban risk (research
 * 2026-12-02) mean a consumer plan may be driven only by a person who is there: a run needs an explicit, attended
 * trigger (the user's Run or a tap on the ask), and unattended work (a background queue, the research loop, a
 * standing task) goes to an API-key or local executor instead.
 */

/** Who or what starts a run. */
export type RunTrigger = "user" | "queue" | "loop" | "standing" | "failover";

/** What the router decides for one run. */
export interface AntigravityVerdict {
  /** The run may start on Antigravity now. */
  allow: boolean;
  /** Where unattended work goes instead (undefined when allowed). */
  routeTo?: "opencode" | "local";
  /** Why, in English. */
  why: string;
}

/** The knobs (all default to the safe side). */
export interface AntigravityPolicySettings {
  /** Let unattended triggers run on Antigravity (for an API or enterprise account only; default false). */
  allowUnattended: boolean;
}

/** Default policy: consumer account, attended runs only. */
export const ANTIGRAVITY_POLICY_DEFAULTS: AntigravityPolicySettings = { allowUnattended: false };

/**
 * Whether a trigger is attended (an explicit user action).
 *
 * @param trigger - What starts the run.
 */
export function isAttendedTrigger(trigger: RunTrigger): boolean {
  return trigger === "user";
}

/**
 * Decides whether a run may start on Antigravity, and where unattended work goes instead.
 *
 * @param run - The trigger, and whether the task is small and low-risk (the local model takes only those).
 * @param policy - The knobs (default {@link ANTIGRAVITY_POLICY_DEFAULTS}).
 * @returns The verdict.
 */
export function antigravityPolicy(run: { trigger: RunTrigger; smallLowRisk?: boolean }, policy: Partial<AntigravityPolicySettings> = {}): AntigravityVerdict {
  const p = { ...ANTIGRAVITY_POLICY_DEFAULTS, ...policy };
  if (isAttendedTrigger(run.trigger)) return { allow: true, why: "started by the user" };
  if (p.allowUnattended) return { allow: true, why: "unattended runs are allowed for this account" };
  return {
    allow: false,
    routeTo: run.smallLowRisk ? "local" : "opencode",
    why: `Antigravity (consumer agy acp) runs only when you start them; ${run.trigger} work goes to an API or local model`,
  };
}
