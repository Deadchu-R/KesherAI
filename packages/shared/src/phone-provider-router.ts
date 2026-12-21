/**
 * The phone's own provider router (r-20261220-23-9). When the computer is off the phone answers by itself through
 * providers whose key or token was synced to it end-to-end encrypted (sealed with hub-crypto, stored in the Android
 * Keystore; nothing in plain text in the cloud). Same rules as the computer: cheapest first, GhostCLI refuses a
 * sensitive question, Gemini only through the user's plan (never an API key) and only for free research. Providers
 * that need a machine (CLI subscriptions) are listed with the reason they are not available. Pure.
 */

/** How a provider can be reached without the computer. */
export type PhoneProviderKind = "free-cloud" | "oauth" | "gemini-plan" | "ghostcli" | "cli";

/** One provider as the phone knows it. */
export interface PhoneProvider {
  id: string;
  kind: PhoneProviderKind;
  /** A synced key or token (sealed on disk) is present on the phone. Never carries the secret itself. */
  hasSecret: boolean;
  /** Cost rank: lower is cheaper. */
  cost: number;
  quotaLeft: boolean;
  /** A hub-side runner is online for this CLI provider. */
  hubRunner?: boolean;
}

/** Why a provider is not usable now (English key; the interface words it). */
export type PhoneUnavailable = "needs-pc" | "no-key" | "quota-out" | "sensitive" | "gemini-research-only" | "gemini-no-key-allowed";

/** The router input. */
export interface PhoneRouteInput {
  providers: readonly PhoneProvider[];
  pcOnline: boolean;
  sensitive: boolean;
  /** The question is research that Gemini's free plan may do. */
  research?: boolean;
}

/** One provider's state. */
export interface PhoneProviderState {
  id: string;
  available: boolean;
  why?: PhoneUnavailable;
}

/** The decision. */
export interface PhoneRoute {
  /** `pc` when the computer is on (preferred), a provider id, or `null` when nothing can answer. */
  via: "pc" | string | null;
  states: PhoneProviderState[];
}

/**
 * Whether one provider can answer this question from the phone, and if not, why.
 *
 * @param p - The provider.
 * @param i - The question's facts.
 * @returns Its state.
 */
export function phoneProviderState(p: PhoneProvider, i: Pick<PhoneRouteInput, "sensitive" | "research">): PhoneProviderState {
  const no = (why: PhoneUnavailable): PhoneProviderState => ({ id: p.id, available: false, why });
  if (p.kind === "cli" && !p.hubRunner) return no("needs-pc");
  if (p.kind === "ghostcli" && i.sensitive) return no("sensitive");
  if (p.kind === "gemini-plan") {
    if (!i.research) return no("gemini-research-only");
    if (!p.hasSecret) return no("no-key");
  } else if (p.kind !== "cli" && !p.hasSecret) return no("no-key");
  if (!p.quotaLeft) return no("quota-out");
  return { id: p.id, available: true };
}

/**
 * Picks the route: the computer when it is on, else the cheapest available provider.
 *
 * @param i - The providers and the question's facts.
 * @returns The route and every provider's state (to show which are available and why others are not).
 */
export function routePhoneProvider(i: PhoneRouteInput): PhoneRoute {
  const states = i.providers.map((p) => phoneProviderState(p, i));
  if (i.pcOnline) return { via: "pc", states };
  const ok = i.providers
    .filter((p) => states.find((s) => s.id === p.id)?.available)
    .sort((a, b) => a.cost - b.cost || a.id.localeCompare(b.id));
  return { via: ok[0]?.id ?? null, states };
}

const WHY: Record<PhoneUnavailable, { he: string; en: string }> = {
  "needs-pc": { he: "דורש מחשב דלוק", en: "needs the computer on" },
  "no-key": { he: "אין מפתח מסונכרן", en: "no synced key" },
  "quota-out": { he: "המכסה נגמרה", en: "quota is out" },
  sensitive: { he: "תוכן רגיש, לא נשלח לשם", en: "sensitive content, not sent there" },
  "gemini-research-only": { he: "ג'מיני רק למחקר חינמי", en: "Gemini is for free research only" },
  "gemini-no-key-allowed": { he: "ג'מיני רק דרך המנוי, לא מפתח", en: "Gemini only through the plan, never a key" },
};

/**
 * One provider state in words.
 *
 * @param s - The state.
 * @param lang - `"he"` or `"en"`.
 * @returns "available" or the reason.
 */
export function phoneProviderWhy(s: PhoneProviderState, lang: "he" | "en"): string {
  if (s.available) return lang === "he" ? "זמין" : "available";
  return s.why ? WHY[s.why][lang] : "";
}
