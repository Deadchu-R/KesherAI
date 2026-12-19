/**
 * Take-over pause (r-20261201-215): before a browser step sends input (a click, typing, a key, a choice, a script) on
 * a sensitive step, the automation stops and the user is asked to do that step themselves. Sensitive steps are
 * sign-in pages (or any password / code field), payment and checkout pages (or any card field), and the final
 * button of a form (pay, place order, buy, confirm, submit, delete). The agent's own input never reaches the page:
 * the user does the step in the browser and presses Continue, and the agent reads the page again and goes on.
 */
import { secretFieldKind } from "./browser-signin.js";
import { isCardLabel } from "./secret-fields.js";

/** Why a step is handed to the user: a sign-in, a payment / checkout, or a final submit button. */
export type TakeoverKind = "login" | "payment" | "submit";

/** One browser step, as the take-over check sees it. */
export interface TakeoverStep {
  /** The tool's name, e.g. browser_click. */
  tool: string;
  /** The tab's address (or the address the step opens). */
  url?: string;
  /** What it acts on, from the last read or snapshot: `button "Place order" (ref e12)`. */
  target?: string;
}

/** The take-over decision: why, and one English sentence for the model and the log. */
export interface TakeoverDecision {
  kind: TakeoverKind;
  reason: string;
}

/** Browser tools that send input to the page. Reading, opening, scrolling and hovering never pause. */
const INPUT_TOOLS = new Set(["browser_click", "browser_click_at", "browser_type", "browser_press_key", "browser_select", "browser_upload", "browser_dialog", "browser_eval"]);

/** Sign-in hosts: accounts.example.com, login.example.com, sso., auth., signin. */
const LOGIN_HOST = /^(accounts?|login|signin|sso|auth|idp)\./i;
/** Sign-in paths on any site. */
const LOGIN_PATH = /\/(log-?in|logon|sign-?in|sign_in|signon|auth|authenticate|authorize|oauth2?|sso|session\/new)(\/|$|\.)/i;
/** Payment hosts (pay., checkout., billing.) and well-known payment sites. */
const PAYMENT_HOST = /^(pay|payments?|checkout|billing|wallet)\.|(^|\.)(paypal\.com|stripe\.com|checkout\.shopify\.com|klarna\.com|afterpay\.com|payboxapp\.com|bitpay\.co\.il)$/i;
/** Checkout and payment paths on any site. */
const PAYMENT_PATH = /\/(checkout|payment|payments|billing|pay|purchase|place-?order|order\/confirm)(\/|$|\.)/i;
/** A button or a submit input, by its role in the snapshot or read label. */
const BUTTON = /^\s*(button|input\s*\(submit\)|input\[type=submit\]|submit|menuitem)\b/i;
/** The final words of a form (English and Hebrew): paying, ordering, confirming, submitting, deleting. */
const FINAL_WORDS = /^\s*(pay\b|pay now|place (your )?order|complete (the )?(order|purchase|payment)|confirm( and pay| order| purchase| payment| delet\w*)?\b|buy( now)?\b|purchase\b|checkout\b|check out\b|submit( order| payment| form| application)?\b|delete\b|delete (account|forever|permanently)|remove account|close account|transfer\b|send (money|payment)|שלם|לתשלום|תשלום|אישור (הזמנה|תשלום|רכישה)|בצע (הזמנה|תשלום)|השלם (הזמנה|רכישה)|קנה|רכוש|לרכישה|שלח טופס|הגש|מחק|מחיקה|אשר (ושלם|מחיקה|תשלום))/i;

/** The host and path of an address, or empty strings. */
function partsOf(url: string | undefined): { host: string; path: string } {
  try {
    const u = new URL(url ?? "");
    return { host: u.hostname.toLowerCase().replace(/^www\./, ""), path: u.pathname };
  } catch {
    return { host: "", path: "" };
  }
}

/**
 * Whether a host is this computer (a dev server): its own pages never pause. Not `*.local`: that is mDNS, other
 * devices on the network (a router's or a NAS's admin page), where a delete or pay button must still pause.
 */
function isLocal(host: string): boolean {
  return host === "localhost" || host === "0.0.0.0" || host === "[::1]" || /^127\./.test(host) || host.endsWith(".localhost");
}

/**
 * Whether a target label is a final submit / pay / confirm / delete button (`button "Place order" (ref e3)`).
 *
 * @param target - The element's label from the last read or snapshot.
 */
export function isFinalButton(target: string | undefined): boolean {
  if (!target || !BUTTON.test(target)) return false;
  const name = /"([^"\n]*)"/.exec(target)?.[1];
  return !!name && FINAL_WORDS.test(name);
}

/**
 * Decides whether a browser step must pause for the user to take over, before any input is sent. Pure.
 *
 * @param step - The tool, the tab's address and the element it acts on.
 * @returns The take-over decision, or undefined for a normal step (a search box, a link, reading, opening a page).
 */
export function classifyTakeover(step: TakeoverStep): TakeoverDecision | undefined {
  if (!INPUT_TOOLS.has(step.tool)) return undefined;
  const { host, path } = partsOf(step.url);
  if (host && isLocal(host)) return undefined;
  const where = host || "this page";
  // The field itself, whatever the page: a password or code field is a sign-in, a card field a payment.
  if (secretFieldKind(step.target)) return { kind: "login", reason: `${where}: this is a password or code field, so the user signs in themselves.` };
  if (isCardLabel(step.target)) return { kind: "payment", reason: `${where}: this is a payment-card field, so the user fills it themselves.` };
  if (host && (LOGIN_HOST.test(host) || LOGIN_PATH.test(path))) return { kind: "login", reason: `${where} is a sign-in page, so the user signs in themselves.` };
  if (host && (PAYMENT_HOST.test(host) || PAYMENT_PATH.test(path))) return { kind: "payment", reason: `${where} is a payment or checkout page, so the user does this step themselves.` };
  if (isFinalButton(step.target)) return { kind: "submit", reason: `${step.target!.replace(/\s*\(ref [^)]*\)$/, "")} is the final step of a form (pay, order, confirm, submit or delete), so the user presses it themselves.` };
  return undefined;
}

/** The card's one line (notifications, the log), in English; the card shows its own Hebrew / English words. */
export function takeoverQuestion(d: TakeoverDecision, site: string): string {
  return `Waiting for you to take over on ${site}: ${d.kind === "login" ? "sign in" : d.kind === "payment" ? "do the payment step" : "press the final button"} yourself, then press Continue.`;
}

/**
 * What the model gets back after a take-over pause. Its command never ran.
 *
 * @param d - The take-over decision.
 * @param answer - The card's answer: `continue…`, `cancel`, `(timed out)`, a Stop note, or undefined when no one can
 *   be asked (an unattended run, a helper).
 */
export function takeoverResult(d: TakeoverDecision, answer: string | undefined): string {
  const head = `TAKE-OVER: ${d.reason} Your command did not run and nothing was typed or clicked.`;
  if (answer === undefined) return `${head} Stop the browser work here: tell the user which step is waiting for them and ask them to tell you when it is done.`;
  if (answer.startsWith("continue")) return `${head} The user took over and says they are done: read the page again (browser_snapshot or browser_read) and go on from what it shows. Do not repeat this step.`;
  if (answer === "(timed out)") return `${head} The user did not take over within 10 minutes. Stop the browser work, tell the user where you stopped, and ask them to tell you when they have done this step.`;
  return `${head} The user chose not to do this step now: do not try it again. Go on with what works without it, or tell the user what you could not do.`;
}
