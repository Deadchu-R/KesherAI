/**
 * Task-based auto-routing for local model profiles.
 *
 * Inspects the outgoing chat request (last user text, attachments and an
 * optional task hint) and returns a profile tag that callers can map to a
 * concrete model id in their own configuration:
 *   - "hebrew"       – Hebrew Unicode in the prompt (\u0590-\u05FF).
 *   - "vision"       – multimodal attachment (image/* content part).
 *   - "code"         – explicit code task hint or fenced code block.
 *   - "deep_offline" – offline-heavy hint (long research / summarisation).
 *   - "chat"         – default when no other signal matches.
 *
 * Pure function with no side effects so it can be unit-tested without a
 * provider registry or running server.
 */

export type RouteProfile = "chat" | "code" | "vision" | "hebrew" | "deep_offline";

export interface RouterInput {
  /** The last user message text (already concatenated if multi-part). */
  text?: string;
  /** Message parts beyond plain text; only `type` is inspected here. */
  parts?: Array<{ type?: string }>;
  /** Optional caller-supplied hint ("code", "deep_offline", …). */
  taskHint?: string;
}

const HEBREW_RE = /[\u0590-\u05FF]/;
const CODE_FENCE_RE = /```/;
const DEEP_OFFLINE_HINTS = ["deep_offline", "deep-offline", "offline", "research", "summarize", "summarise"];
const CODE_HINTS = ["code", "coding", "refactor", "debug", "implement", "fix"];

/**
 * Decide which profile a request belongs to. Order matters: Hebrew wins over
 * vision so a Hebrew caption on an image still routes to the Hebrew-tuned
 * model; explicit task hints win over text heuristics.
 */
export function routeRequest(input: RouterInput): RouteProfile {
  const hint = input.taskHint?.trim().toLowerCase();
  if (hint && DEEP_OFFLINE_HINTS.includes(hint)) return "deep_offline";
  if (hint && CODE_HINTS.includes(hint)) return "code";

  const hasImage = input.parts?.some((p) => p?.type === "image") ?? false;
  const text = input.text ?? "";
  if (HEBREW_RE.test(text)) return "hebrew";
  if (hasImage) return "vision";
  if (CODE_FENCE_RE.test(text) || hint === "code") return "code";
  return "chat";
}