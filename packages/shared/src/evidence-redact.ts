/**
 * Evidence hygiene for security findings (checklist "evidence-hygiene"): masks what must never be stored or shown in a
 * finding. Builds on {@link redactLeaks} (keys, passwords, emails, phones, ids, cards) and adds the web-evidence
 * kinds it does not know: `Authorization` headers, bearer tokens, cookies and `kd_`/`kw_` hub and phone keys.
 */
import { redactLeaks } from "./leak-guard.js";

/** What replaces a masked secret. */
export const EVIDENCE_MASK = "[redacted]";

const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(authorization|proxy-authorization)(\s*[:=][ \t]*)(?:(?:bearer|basic|token)[ \t]+)?[^\s,;"']+/gi, `$1$2${EVIDENCE_MASK}`],
  [/\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${EVIDENCE_MASK}`],
  [/\b((?:set-)?cookie)(\s*:\s*)[^\r\n]+/gi, `$1$2${EVIDENCE_MASK}`],
  [/\b(k[dw]_[A-Za-z0-9_-]{6,})/g, EVIDENCE_MASK],
];

/**
 * Masks tokens, cookies and personal data in a piece of evidence (a request, a response, a log line).
 *
 * @param text - The evidence text.
 * @returns The text with secrets and personal data masked; the same text when there is nothing to hide.
 */
export function redactEvidence(text: string): string {
  let out = text;
  for (const [re, to] of RULES) out = out.replace(re, to);
  return redactLeaks(out).text;
}
