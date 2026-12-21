/**
 * Checks a Gemini API key (`GEMINI_API_KEY`) before it is saved. The key itself is stored sealed by the system
 * (config.ts `secretSlots`, `provider:gemini`: DPAPI, Keychain), never in plain text.
 */

/** The result of {@link checkGeminiKey}. */
export interface GeminiKeyCheck {
  ok: boolean;
  /** Why it failed: a short reason in English (the interface translates). */
  reason?: "empty" | "format" | "rejected" | "network";
  /** Guidance to limit the key, shown after a good check. */
  advice: string[];
}

/** How to limit a key (Google AI Studio / Cloud Console). */
export const GEMINI_KEY_ADVICE: string[] = [
  "Restrict the key to the Generative Language API only (Cloud Console > APIs & Services > Credentials).",
  "Use a key made only for KesherAI; do not reuse one from another app.",
  "Set a quota or budget alert on the project, and rotate the key if it ever appears in a log or a commit.",
];

/**
 * Asks Google for the model list with the key (a call that costs nothing).
 *
 * @param key - The key as the user typed it.
 * @param fetchImpl - The fetch to use (tests pass their own).
 * @returns Whether the key works, and advice on limiting it.
 */
export async function checkGeminiKey(key: string, fetchImpl: typeof fetch = fetch): Promise<GeminiKeyCheck> {
  const k = key.trim();
  if (!k) return { ok: false, reason: "empty", advice: [] };
  if (!/^[\w-]{20,200}$/.test(k)) return { ok: false, reason: "format", advice: [] };
  try {
    // The key goes in a header, not the URL, so it stays out of logs.
    const r = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { headers: { "x-goog-api-key": k } });
    if (r.status === 400 || r.status === 401 || r.status === 403) return { ok: false, reason: "rejected", advice: [] };
    if (!r.ok) return { ok: false, reason: "network", advice: [] };
    return { ok: true, advice: GEMINI_KEY_ADVICE };
  } catch {
    return { ok: false, reason: "network", advice: [] };
  }
}
