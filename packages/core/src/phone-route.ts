/**
 * The phone question router (r-20261220-19): a question asked from the phone goes to what is available right now,
 * never to something that must be started for it.
 *
 * Order: the CPU model (loaded, or allowed to load by the daytime rule), else the graphics-card model but ONLY when it
 * is already loaded (a phone question never loads the GPU model), else a provider (cloud) with quota left. While a game
 * runs nothing local answers, even a loaded model. By day a local model that is not loaded stays off unless the user
 * acted (`cpu.allowedToLoad` carries that rule: the quick-answer settings and hours, see `quickLocalAllowed`).
 */

/** What the PC can offer a phone question right now. */
export interface PhoneRouteState {
  /** A game runs (or blocks local models). */
  game: boolean;
  /** The processor model: set up, already loaded, and whether it may be loaded now (hours / small-model rule). */
  cpu?: { loaded: boolean; allowedToLoad: boolean };
  /** The graphics-card model: set up and whether it is already loaded. */
  gpu?: { loaded: boolean };
  /** Providers (cloud) that can answer now: set up and with quota left. */
  providers: number;
  /** Providers that are set up but whose quota is out now (skipped; named in the reason). */
  quotaOut?: string[];
}

/** Where a phone question goes and why (the reason is shown next to the model's name). */
export type PhoneRoute = { to: "cpu" | "gpu" | "provider" | "none"; reason: string };

/**
 * Chooses where a phone question is answered.
 *
 * @param s - What is available now.
 * @returns The choice and a short reason.
 */
export function routePhoneQuestion(s: PhoneRouteState): PhoneRoute {
  const out = s.quotaOut?.length ? `; quota out: ${s.quotaOut.join(", ")}` : "";
  const cloud = (reason: string): PhoneRoute => (s.providers > 0 ? { to: "provider", reason: `${reason}${out}` } : { to: "none", reason: `${reason}${out}; no provider with quota left` });
  if (s.game) return cloud("a game runs, no local model");
  if (s.cpu?.loaded) return { to: "cpu", reason: "CPU model is loaded" };
  if (s.gpu?.loaded) return { to: "gpu", reason: "GPU model was already loaded" };
  if (s.cpu?.allowedToLoad) return { to: "cpu", reason: "CPU model, allowed to load now" };
  return cloud(s.cpu || s.gpu ? "no local model ready (by day nothing is loaded for a phone question)" : "no local model set up");
}
