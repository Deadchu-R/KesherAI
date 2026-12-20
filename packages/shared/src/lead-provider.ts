/**
 * The lead provider (Roee, 15.12: "every provider must be able to replace you"). The lead role (assign and run tasks,
 * review PRs, merge green PRs that match their task, install-when-free, release in sets, keep HANDOFF / WORK_LIST /
 * NEEDS_ROEE) is not Claude-only: any provider in the order below may hold it, and the playbook it reads at start is
 * docs/LEAD_PLAYBOOK.md.
 *
 * {@link pickLead} is the one decision: the current lead keeps the role while it has quota and is not failing; when its
 * quota is used up, or it failed {@link LEAD_FAILS.maxStreak} times in a row, the role goes to the next provider in the
 * order that is ready, and never to one that keeps failing (it must stay clean for {@link LEAD_FAILS.coolMs}). When
 * nobody is ready the current lead stays and the owner is told. The sensitive-task restrictions do not depend on the lead
 * ({@link leadMayHandle}). Pure (no I/O), so the PC, the page, the phone and the tests share it.
 */

/** Providers that may lead. */
export type LeadProviderId = "claude" | "codex" | "gemini" | "ghostcli" | "opencode" | "local";

/** Every provider that may lead, in the default order. */
export const LEAD_PROVIDERS: readonly LeadProviderId[] = ["claude", "codex", "gemini", "ghostcli", "opencode", "local"];

/** Settings (config `lead`). */
export interface LeadSettings {
  /** The provider that leads now. */
  current: LeadProviderId;
  /** The fallback order after the current one. */
  order: LeadProviderId[];
  /** Hand over by itself (default on); off: the owner is told and picks. */
  auto: boolean;
}

/** The failure rules. */
export const LEAD_FAILS = {
  /** Failures in a row that make a lead (or a candidate) "failing". */
  maxStreak: 3,
  /** How long a failing provider stays out after its last failure. */
  coolMs: 6 * 3600_000,
} as const;

/** What the picker knows about one provider. */
export interface LeadCandidate {
  id: LeadProviderId;
  /** Quota left now (false: used up, capped, rate-limited). */
  hasQuota: boolean;
  /** Failures in a row as lead (or as a run), 0 when the last one worked. */
  failStreak: number;
  /** When it last failed (ms). */
  lastFailAt?: number;
  /** Signed in / installed / reachable. */
  ready: boolean;
}

/** The default settings. */
export const LEAD_DEFAULTS: LeadSettings = { current: "claude", order: ["codex", "gemini", "ghostcli", "opencode", "local"], auto: true };

/**
 * Settings as saved, cleaned: known providers only, each once, the current one not in the order, the ones left out at the end.
 *
 * @param saved - What was saved (anything).
 */
export function cleanLeadSettings(saved: unknown): LeadSettings {
  const o = (saved && typeof saved === "object" ? saved : {}) as Partial<Record<keyof LeadSettings, unknown>>;
  const known = (x: unknown): x is LeadProviderId => LEAD_PROVIDERS.includes(x as LeadProviderId);
  const current = known(o.current) ? o.current : LEAD_DEFAULTS.current;
  const given = Array.isArray(o.order) ? o.order.filter(known) : [];
  const order = [...new Set([...given, ...LEAD_DEFAULTS.order, ...LEAD_PROVIDERS])].filter((x) => x !== current);
  return { current, order, auto: o.auto === undefined ? LEAD_DEFAULTS.auto : o.auto === true };
}

/**
 * Whether a provider keeps failing now (a streak, and the last failure not yet cooled down).
 *
 * @param c - The provider.
 * @param now - The time now (ms).
 */
export function leadFailing(c: LeadCandidate, now: number): boolean {
  return c.failStreak >= LEAD_FAILS.maxStreak && (c.lastFailAt === undefined || now - c.lastFailAt < LEAD_FAILS.coolMs);
}

/** The decision. */
export interface LeadDecision {
  /** Who leads after this. */
  lead: LeadProviderId;
  /** Whether the role moved. */
  handedOver: boolean;
  /** Why (English, for the log and the card). */
  why: string;
  /** True when the lead should move but nobody is ready: tell the owner. */
  needOwner: boolean;
}

/**
 * Who leads now.
 *
 * @param s - The settings.
 * @param all - What is known about each provider (missing ones count as not ready).
 * @param now - The time now (ms).
 */
export function pickLead(s: LeadSettings, all: readonly LeadCandidate[], now: number): LeadDecision {
  const by = new Map(all.map((c) => [c.id, c]));
  const cur = by.get(s.current);
  const bad = !cur || !cur.ready ? "not ready" : !cur.hasQuota ? "out of quota" : leadFailing(cur, now) ? "keeps failing" : undefined;
  if (!bad) return { lead: s.current, handedOver: false, why: `${s.current} keeps the lead`, needOwner: false };
  if (!s.auto) return { lead: s.current, handedOver: false, why: `${s.current} is ${bad}; automatic handover is off`, needOwner: true };
  for (const id of s.order) {
    const c = by.get(id);
    if (c && c.ready && c.hasQuota && !leadFailing(c, now)) return { lead: id, handedOver: true, why: `${s.current} is ${bad}; ${id} takes the lead`, needOwner: false };
  }
  return { lead: s.current, handedOver: false, why: `${s.current} is ${bad}; no other provider is ready`, needOwner: true };
}

/**
 * Whether a task may go to a provider. The lead never widens this: a sensitive, private or security task keeps its
 * restrictions whoever leads, so the lead's own provider (which may be a relay or a service that may train) is allowed
 * only when it is a provider that may see such tasks.
 *
 * @param lead - The lead's provider.
 * @param sensitive - The task is sensitive, private or security-related.
 */
export function leadMayHandle(lead: LeadProviderId, sensitive: boolean): boolean {
  return !sensitive || lead === "claude" || lead === "local";
}

/**
 * The note that tells every chat and the hub who leads.
 *
 * @param s - The settings.
 */
export function leadBadge(s: LeadSettings): string {
  return `Lead: ${s.current}`;
}
