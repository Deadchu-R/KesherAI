import { taskSensitivity } from "./task-inbox.js";

/** How a provider is reached (decides whether the phone can call it with the PC off). */
export type PhoneProviderKind = "free-cloud" | "oauth-cloud" | "gemini-plan" | "gemini-key" | "cli";

/** One provider as the phone knows it (synced from the PC end-to-end encrypted; never the secret itself). */
export interface PhoneProvider {
  id: string;
  kind: PhoneProviderKind;
  /** Lower is cheaper; the router tries the cheapest first (free clouds are 0). */
  cost: number;
  /** The synced secret sits in the Android Keystore sealed (encrypted); a plain copy is never used. */
  sealed: boolean;
  /** A secret or sign-in has reached the phone at all. */
  synced: boolean;
  /** For `cli` kinds: a hub-side runner exists for it (off by default; check the provider's terms first). */
  hubRunner?: boolean;
  /** The relay refuses sensitive text (GhostCLI). */
  refusesSensitive?: boolean;
}

/** Availability of one provider right now, with the reason when it is not. */
export interface PhoneProviderStatus {
  id: string;
  available: boolean;
  /** English, short; why it is not available (empty when it is). */
  reason: string;
}

/** The router's answer. */
export interface PhoneRoute {
  /** `pc`: send to the PC (it is on); `phone`: call `provider` directly; `none`: nothing can answer. */
  path: "pc" | "phone" | "none";
  provider?: string;
  status: PhoneProviderStatus[];
}

/** What {@link routePhone} reads. */
export interface PhoneRouteInput {
  pcOnline: boolean;
  /** The prompt text (scanned with the same sensitivity rule as the PC). */
  text: string;
  /** A free-Gemini research question: only the plan-based Gemini may take it. */
  research?: boolean;
  providers: readonly PhoneProvider[];
}

/**
 * Why a provider cannot answer on the phone with the PC off (empty when it can). Same rules as the PC: Gemini only through
 * the plan (never a key), GhostCLI refuses sensitive text, CLI subscriptions need a machine (a hub runner), nothing plain.
 *
 * @param p - The provider.
 * @param sensitive - Whether the prompt is sensitive.
 * @param research - Whether it is a research question.
 */
export function phoneUnavailableReason(p: PhoneProvider, sensitive: boolean, research: boolean): string {
  if (p.kind === "gemini-key") return "Gemini is used only through the plan, never an API key";
  if (p.refusesSensitive && sensitive) return "refuses text that looks sensitive";
  if (p.kind === "cli" && !p.hubRunner) return "needs a machine to run; the PC is off and no hub runner is on";
  if (!p.synced) return "not synced to the phone yet";
  if (p.kind !== "cli" && !p.sealed) return "key is not stored encrypted on the phone";
  if (research && p.kind !== "gemini-plan") return "research uses the free Gemini plan only";
  if (!research && p.kind === "gemini-plan") return "Gemini plan is kept for research";
  return "";
}

/**
 * Picks where a phone message goes: the PC when it is on, else the cheapest available provider the phone can call itself.
 * Every provider is listed with why it is (not) available.
 *
 * @param i - PC state, prompt and the synced providers.
 */
export function routePhone(i: PhoneRouteInput): PhoneRoute {
  const sensitive = taskSensitivity({ title: i.text }).level === "sensitive";
  const status = i.providers.map((p): PhoneProviderStatus => {
    const reason = phoneUnavailableReason(p, sensitive, !!i.research);
    return { id: p.id, available: !reason, reason };
  });
  if (i.pcOnline) return { path: "pc", status };
  const ok = i.providers.filter((p, n) => status[n]!.available).sort((a, b) => a.cost - b.cost);
  return ok[0] ? { path: "phone", provider: ok[0].id, status } : { path: "none", status };
}
