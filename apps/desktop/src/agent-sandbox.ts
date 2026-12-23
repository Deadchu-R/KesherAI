/**
 * The built-in browser agent's sandbox: the pure parts, kept apart from Electron so they are tested.
 *
 * - The model's own browsing runs in its own session partition (`persist:agent-sandbox`), apart from the user's
 *   sign-ins (`persist:kesher-browser*`): the page cannot use the user's cookies, and the user's tabs cannot see its.
 * - Everything the model reads from a page is marked `untrusted` (it is data, never instructions) and has its hidden
 *   Unicode tag characters (U+E0000..U+E007F, invisible text used for prompt injection) removed.
 */

/** The partition of the model's sandboxed tabs. */
export const AGENT_SANDBOX_PARTITION = "persist:agent-sandbox";

/**
 * Removes the invisible Unicode tag characters (U+E0000..U+E007F) from a text.
 *
 * @param text - Text read from a page.
 * @returns The text without them.
 */
export function stripUnicodeTags(text: string): string {
  return text.replace(/[\u{E0000}-\u{E007F}]/gu, "");
}

function clean(value: unknown): unknown {
  if (typeof value === "string") return stripUnicodeTags(value);
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [stripUnicodeTags(k), clean(v)]));
  return value;
}

/**
 * Marks a page observation as untrusted and strips hidden Unicode tags from all its text.
 *
 * @param observation - What the page reader returned.
 * @returns An object with `untrusted: true` (an object keeps its fields; anything else goes in `content`).
 */
export function taintObservation(observation: unknown): Record<string, unknown> {
  const c = clean(observation);
  if (c && typeof c === "object" && !Array.isArray(c)) return { ...(c as Record<string, unknown>), untrusted: true };
  return { content: c, untrusted: true };
}
