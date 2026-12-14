/**
 * The "receipt" of approval card v2 (r-20261201-160): what a browser or computer action will do, said before the user
 * answers. One line of summary, the target (site or app, and the element), the payload (text to type, address, keys,
 * value, file) for a left-to-right block, a risk level that is a word and an icon (never colour alone), whether the
 * action touches a password, code or card field (KesherAI never types those: secret-fields.ts) and whether it writes
 * (then nothing on the card gets the focus that a stray Enter could press).
 *
 * Pure: the language comes in as `he`, so node:test can check it without a page.
 */

/** The facts of a control card the receipt needs (a subset of @kesher/shared's `ControlCard`). */
export interface ReceiptCard {
  kind: "browser" | "computer";
  verb: string;
  site?: string;
  app?: string;
  window?: string;
  target?: string;
  why: string[];
  /** The server's word that the target is a password, one-time code or payment-card field. */
  secret?: "password" | "otp" | "card";
}

/** How risky the action is: low (reads or moves), medium (changes something), high (sensitive, leaves the task, secrets). */
export type ReceiptRisk = "low" | "medium" | "high";

/** One line of the payload block: what it is and its value (already masked when it is a secret). */
export interface ReceiptPayload {
  label: string;
  value: string;
  masked: boolean;
}

/** What the card shows before the buttons. */
export interface Receipt {
  /** One sentence: what will happen. */
  summary: string;
  /** Where: the site or app (and window), left-to-right. */
  where?: string;
  /** What it acts on (`textbox "Search"`), left-to-right. */
  target?: string;
  payload: ReceiptPayload[];
  risk: ReceiptRisk;
  /** The risk as a word ("High risk"). */
  riskText: string;
  /** The field is a password, code or card field: the card says KesherAI never types it. */
  secret?: "password" | "otp" | "card";
  /** The note for that, or undefined. */
  secretNote?: string;
  /** The action changes something (types, clicks, uploads…): no automatic focus on Allow. */
  write: boolean;
}

/** Verbs that only look, scroll or move between pages: they change nothing on a site or in an app. */
const NOT_WRITE = new Set(["open", "navigate", "scroll", "hover", "focus window", "move window", "emulate", "wait", "screenshot", "zoom", "find", "find visual", "tree", "windows", "read", "snapshot", "inspect", "tabs", "cursor position", "clipboard read", "help status", "console", "network"]);
/** Labels that look like a password, code or card field (English and Hebrew), when the server did not say. */
const PASSWORD_LABEL = /passw|passwd|(?:^|[^a-z])pwd(?:[^a-z]|$)|pass.?code|pass.?phrase|סיסמ/i;
const OTP_LABEL = /one.?time.?(?:code|pass)|(?:^|[^a-z])otp(?:[^a-z]|$)|verification.?code|2fa|קוד.?(?:חד.?פעמי|אימות)/i;
const CARD_LABEL = /card.?(?:num|no\b|number)|credit.?card|cvv|cvc|\bcsc\b|card.?exp|exp(?:iry|iration).?(?:date|month|year)|\bmm\s*\/\s*yy|מספר.?(?:ה)?כרטיס|כרטיס.?אשראי|תוקף.?(?:ה)?כרטיס|קוד.?(?:ה)?אבטחה/i;
/** A click on something that sends, pays, buys or deletes: high risk even on an ordinary site. */
const FINAL_CLICK = /\b(send|submit|pay|buy|purchase|order|checkout|delete|remove|transfer|confirm|publish|post)\b|שלח|תשלום|לתשלום|קנ[הי]|רכוש|הזמ[ןנ]|מחק|העבר|אשר|פרסם/i;
/** Values that look like a secret even in an ordinary field: a card-length number, an API key or token. */
const SECRET_VALUE = /(?:\d[ -]?){13,19}|\b(?:sk|pk|ghp|gho|xox[abp]|AKIA)[-_A-Za-z0-9]{12,}|\beyJ[A-Za-z0-9_-]{20,}/;

/**
 * Whether a field label names a password, one-time code or payment-card field.
 *
 * @param label - The element's label (`textbox "Password"`), or undefined.
 * @returns The kind, or undefined for an ordinary field.
 */
export function secretOfLabel(label: string | undefined): "password" | "otp" | "card" | undefined {
  if (!label) return undefined;
  const quoted = /"([^"\n]*)"/.exec(label)?.[1] ?? label;
  if (CARD_LABEL.test(quoted)) return "card";
  if (PASSWORD_LABEL.test(quoted)) return "password";
  if (OTP_LABEL.test(quoted)) return "otp";
  return undefined;
}

/**
 * A value as the card shows it: masked (dots, keeping at most the last 4 characters of a long one) when it is a secret.
 *
 * @param value - The value the action would type or set.
 * @param secret - Whether the field (or the value itself) is a secret.
 * @returns The text to show and whether it was masked.
 */
export function maskValue(value: string, secret: boolean): { value: string; masked: boolean } {
  if (!secret && !SECRET_VALUE.test(value)) return { value: value.length > 400 ? `${value.slice(0, 400)}…` : value, masked: false };
  const tail = value.length >= 12 ? value.replace(/\s+/g, "").slice(-4) : "";
  return { value: `${"•".repeat(Math.min(8, Math.max(4, value.length - tail.length)))}${tail}`, masked: true };
}

/** Whether a verb changes something (types, clicks, presses, uploads, runs code…). */
export function isWriteVerb(verb: string): boolean {
  return !NOT_WRITE.has(verb);
}

/**
 * The risk level of an action: high on a sensitive site, off the task's sites, for JavaScript or uploads, a secret
 * field or a click that sends, pays or deletes; medium for any other change; low for opening, scrolling and reading.
 *
 * @param c - The card's facts.
 * @param secret - The field's secret kind, if any.
 */
export function riskOf(c: ReceiptCard, secret?: string): ReceiptRisk {
  if (secret || c.why.some((w) => w === "sensitive" || w === "origin" || w === "js")) return "high";
  if (c.verb === "eval" || c.verb === "upload" || c.verb === "batch") return "high";
  if ((c.verb === "click" || c.verb === "invoke" || c.verb === "click at") && c.target && FINAL_CLICK.test(c.target)) return "high";
  return isWriteVerb(c.verb) ? "medium" : "low";
}

/**
 * Builds the receipt of one control action.
 *
 * @param c - The card's facts from the server.
 * @param input - The tool's input (text, value, url, keys, path…).
 * @param he - Hebrew (true) or English.
 * @returns The summary, where, target, payload lines, risk and secret note.
 */
export function buildReceipt(c: ReceiptCard, input: Record<string, unknown>, he: boolean): Receipt {
  const L = (h: string, e: string) => (he ? h : e);
  const iso = (x: string) => `⁨${x}⁩`;
  const secret = c.secret ?? (isWriteVerb(c.verb) ? secretOfLabel(c.target) : undefined);
  const where = c.kind === "browser" ? c.site : [c.app, c.window].filter(Boolean).join(" · ") || undefined;
  const str = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : undefined);
  const payload: ReceiptPayload[] = [];
  const add = (label: string, raw: string | undefined, mask = false) => {
    if (raw === undefined || raw === "") return;
    const m = maskValue(raw, mask);
    payload.push({ label, ...m });
  };
  const text = str("text") ?? str("value");
  if (text !== undefined) add(L("טקסט", "Text"), text, !!secret);
  const values = Array.isArray(input.values) ? input.values.filter((v): v is string => typeof v === "string") : undefined;
  if (values?.length) add(L("בחירה", "Choice"), values.join(", "), !!secret);
  add(L("כתובת", "Address"), str("url"));
  add(L("מקשים", "Keys"), str("keys") ?? str("key") ?? str("combo"));
  add(L("קובץ", "File"), str("path"));
  add(L("קוד", "Code"), str("code") ?? str("script") ?? str("expression"));
  const tgt = c.target ? iso(c.target) : L("הרכיב", "the element");
  const on = where ? L(` ב-${iso(where)}`, ` on ${iso(where)}`) : "";
  let summary: string;
  switch (c.verb) {
    case "type":
    case "set value":
      summary = secret ? L(`ניסיון להקליד בשדה סודי ${tgt}${on}: חסום`, `An attempt to type into the secret field ${tgt}${on}: blocked`) : L(`יקליד ${text?.length ?? 0} תווים ב-${tgt}${on}.`, `Types ${text?.length ?? 0} characters into ${tgt}${on}.`);
      break;
    case "click":
    case "invoke":
    case "click at":
      summary = L(`ילחץ על ${tgt}${on}.`, `Clicks ${tgt}${on}.`);
      break;
    case "select":
      summary = L(`יבחר ב-${tgt}${on}.`, `Chooses in ${tgt}${on}.`);
      break;
    case "open":
    case "navigate":
      summary = L(`יפתח ${iso(str("url") ?? where ?? "")}.`, `Opens ${iso(str("url") ?? where ?? "")}.`);
      break;
    case "press key":
    case "key":
      summary = L(`ילחץ על מקשים${on}.`, `Presses keys${on}.`);
      break;
    case "upload":
      summary = L(`ישלח קובץ${on}.`, `Sends a file${on}.`);
      break;
    case "eval":
      summary = L(`יריץ JavaScript${on}.`, `Runs JavaScript${on}.`);
      break;
    default:
      summary = L(`יבצע ${c.verb}${on}.`, `Does "${c.verb}"${on}.`);
  }
  const risk = riskOf(c, secret);
  const riskText = risk === "high" ? L("סיכון גבוה", "High risk") : risk === "medium" ? L("סיכון בינוני: משנה משהו", "Medium risk: changes something") : L("סיכון נמוך", "Low risk");
  const secretNote = secret
    ? secret === "card"
      ? L("חסום: KesherAI אף פעם לא מקליד מספרי כרטיס אשראי. הקלד את זה בעצמך.", "Blocked: KesherAI never types card numbers. Type it yourself.")
      : L("חסום: KesherAI אף פעם לא מקליד סיסמאות או קודים. הקלד את זה בעצמך.", "Blocked: KesherAI never types passwords or codes. Type it yourself.")
    : undefined;
  return { summary, ...(where ? { where } : {}), ...(c.target ? { target: c.target } : {}), payload, risk, riskText, ...(secret ? { secret, secretNote } : {}), write: isWriteVerb(c.verb) };
}
