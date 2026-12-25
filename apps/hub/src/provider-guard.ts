/**
 * The leak guard on a request the hub is about to forward. The computer's own guard already ran there with the user's
 * privacy setting; this one hides only what must never leave: private keys, API keys and passwords.
 */
import { findLeaks, LEAK_PLACEHOLDER } from "../../../packages/shared/src/hub.js";

const HARD = new Set(["private-key", "key", "password"]);
/** Opaque fields a provider checks byte for byte (thinking signatures and the like). */
const OPAQUE = new Set(["signature", "thought_signature", "thoughtSignature", "encrypted_content"]);
const CALL_ID = /^(call|toolu|fc|msg)[_-][\w-]+$/;

/** One text with its hard secrets hidden. */
export function hideSecrets(text: string): string {
  let out = "";
  let at = 0;
  for (const h of findLeaks(text)) {
    if (!HARD.has(h.kind)) continue;
    out += text.slice(at, h.start) + LEAK_PLACEHOLDER[h.kind];
    at = h.end;
  }
  return out + text.slice(at);
}

/**
 * A request body with the hard secrets in its texts hidden. Inline pictures and provider-checked fields stay as sent.
 *
 * @param x - Any JSON value.
 * @returns The same shape.
 */
export function guardBody(x: unknown): unknown {
  if (typeof x === "string") return x.startsWith("data:") || CALL_ID.test(x) ? x : hideSecrets(x);
  if (Array.isArray(x)) return x.map(guardBody);
  if (!x || typeof x !== "object") return x;
  const o = x as Record<string, unknown>;
  const inline = o.type === "base64" || o.type === "redacted_thinking";
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "string" && (OPAQUE.has(k) || (inline && k === "data")) ? v : guardBody(v)]));
}
