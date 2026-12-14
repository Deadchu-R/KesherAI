/**
 * Hard locks for the browser tools (r-20261201-64): password, one-time-code and payment-card fields are never read or
 * written by the agent. The page-acting code (cdp.ts, browser-bridge.ts, apps/browser-extension/page.js) asks here
 * whether an element is such a field; typing, choosing, pressing keys in it and reading its value are refused, and
 * its value never reaches the model (snapshots and inspect show "(hidden)").
 *
 * apps/browser-extension/page.js runs inside pages and cannot import this file: it keeps its own copy of these rules
 * (`secretField`), and secret-fields.test.ts checks that both agree.
 */

/** What kind of secret a field takes. */
export type SecretFieldKind = "password" | "otp" | "card";

/** What the browser knows about a field: its tag, attributes (lower-case names) and its accessible label. */
export interface FieldFacts {
  /** Tag name, any case ("input", "SELECT"). */
  tag?: string;
  /** The element's attributes by lower-case name (type, autocomplete, name, id, aria-label, placeholder…). */
  attrs?: Record<string, string | undefined>;
  /** Its accessible name or the label the snapshot shows ("Card number"). */
  label?: string;
}

/** autocomplete tokens of payment cards (the HTML spec's cc-* set, minus the cardholder's name and the card type). */
const CARD_AUTOCOMPLETE = /(?:^|\s)cc-(?:number|csc|exp|exp-month|exp-year)(?:\s|$)/;
/** autocomplete tokens of passwords. */
const PASSWORD_AUTOCOMPLETE = /(?:^|\s)(?:current-password|new-password)(?:\s|$)/;
/** autocomplete token of one-time codes. */
const OTP_AUTOCOMPLETE = /(?:^|\s)one-time-code(?:\s|$)/;
/** Words in a name, id, aria-label, placeholder or label that say "card number, CVV/CVC, expiry" (English and Hebrew). */
const CARD_WORDS = /card.?(?:num|no\b|number)|credit.?card|(?:^|[^a-z])cc.?(?:num|number)|cvv|cvc|cvn|\bcsc\b|card.?(?:code|verification|security)|card.?exp|exp(?:iry|iration)?.?(?:date|month|year)|\bmm\s*\/\s*yy|מספר.?(?:ה)?כרטיס|כרטיס.?אשראי|תוקף.?(?:ה)?כרטיס|קוד.?(?:ה)?אבטחה|ספרות.?(?:ה)?אבטחה/i;
/** Words that say "password" (name="pwd" and friends, Hebrew too). */
const PASSWORD_WORDS = /passw|passwd|(?:^|[^a-z])pwd(?:[^a-z]|$)|pass.?code|pass.?phrase|סיסמ/i;
/** Words that say "one-time code". */
const OTP_WORDS = /one.?time.?(?:code|pass)|(?:^|[^a-z])otp(?:[^a-z]|$)|verification.?code|2fa|mfa.?code|קוד.?(?:חד.?פעמי|אימות)/i;

/** The editable and choosable tags (a "Card number" heading or button is not a field). */
const FIELD_TAGS = new Set(["input", "textarea", "select"]);
/** input types that never hold a secret value. */
const NOT_SECRET_TYPES = new Set(["button", "submit", "reset", "checkbox", "radio", "file", "image", "hidden", "range", "color"]);

/**
 * Whether a field takes a password, a one-time code or a payment-card value (number, CVV/CVC, expiry). Checks
 * `type=password`, the autocomplete tokens (current-password, new-password, one-time-code, cc-number, cc-csc,
 * cc-exp…) and, as a heuristic, the name, id, aria-label, placeholder and label words.
 *
 * @param f - The field's tag, attributes and label. Without a tag only the attributes and label count (a
 *   snapshot line); with a tag, only inputs, text areas, list boxes and editable elements can be secret.
 * @returns The kind of secret, or `undefined` for an ordinary field.
 */
export function secretFieldOf(f: FieldFacts): SecretFieldKind | undefined {
  const a = f.attrs ?? {};
  const tag = f.tag?.toLowerCase();
  const editable = a.contenteditable !== undefined && /^(?:|true|plaintext-only)$/i.test(a.contenteditable);
  if (tag && !FIELD_TAGS.has(tag) && !editable && (a.role ?? "").toLowerCase() !== "textbox") return undefined;
  const type = (a.type ?? "").toLowerCase();
  if (tag === "input" && NOT_SECRET_TYPES.has(type)) return undefined;
  if (type === "password") return "password";
  const auto = (a.autocomplete ?? "").toLowerCase();
  if (PASSWORD_AUTOCOMPLETE.test(auto)) return "password";
  if (OTP_AUTOCOMPLETE.test(auto)) return "otp";
  if (CARD_AUTOCOMPLETE.test(auto)) return "card";
  const words = [a.name, a.id, a["aria-label"], a.placeholder, a["data-testid"], f.label].filter(Boolean).join(" ");
  if (!words) return undefined;
  if (CARD_WORDS.test(words)) return "card";
  if (PASSWORD_WORDS.test(words)) return "password";
  if (OTP_WORDS.test(words)) return "otp";
  return undefined;
}

/**
 * Whether a snapshot or read label (`textbox "Card number"`, `field (text) "CVC"`) names a payment-card field.
 * Passwords and codes by label stay with browser-signin.ts's `secretFieldKind` (the sign-in card).
 *
 * @param label - The field's label from the last read of the tab.
 * @returns `true` for a card number, CVV/CVC or expiry field.
 */
export function isCardLabel(label: string | undefined): boolean {
  if (!label) return false;
  const quoted = /"([^"\n]*)"/.exec(label)?.[1] ?? label;
  return CARD_WORDS.test(quoted);
}

/**
 * The refusal the browser tools give for a secret field.
 *
 * @param kind - The field's kind.
 * @param action - `write` (type, choose, press keys) or `read` (its value).
 * @returns One sentence for the model, telling it to leave the field to the user.
 */
export function secretFieldRefusal(kind: SecretFieldKind, action: "write" | "read"): string {
  const what = kind === "card" ? "a payment-card field (card number, CVV/CVC or expiry)" : kind === "otp" ? "a one-time code field" : "a password field";
  return `Refused: this is ${what}. KesherAI never ${action === "write" ? "types into, fills or changes" : "reads"} password, code or card fields; ask the user to do it themselves.`;
}

/** Keys that only move around or submit, so they are allowed while a secret field has the focus. */
const MOVE_KEYS = new Set(["Tab", "Escape", "Enter", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);

/**
 * Whether a key press may go to a focused secret field: moving away (Tab, arrows, Escape) and Enter are fine;
 * characters, Backspace, Delete and shortcuts (paste, copy, select all) would write or read the value.
 *
 * @param combo - The key or combination as browser_press_key takes it ("a", "Control+v", "Shift+Tab").
 * @returns `true` when the key neither writes nor reads the field.
 */
export function keyAllowedInSecretField(combo: string): boolean {
  const parts = combo.split("+").map((p) => p.trim()).filter(Boolean);
  const key = parts.pop() ?? "";
  if (parts.some((m) => !/^shift$/i.test(m))) return false;
  return MOVE_KEYS.has(key);
}
