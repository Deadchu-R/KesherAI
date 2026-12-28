/**
 * Take-over pause (r-20261201-215): before a browser step sends input (a click, typing, a key, a choice, a script) on
 * a sensitive step, the automation stops and the user is asked to do that step themselves. Sensitive steps are
 * sign-in pages (or any password / code field), payment and checkout pages (or any card field), and the final
 * button of a form (pay, place order, buy, confirm, submit, delete). The agent's own input never reaches the page:
 * the user does the step in the browser and presses Continue, and the agent reads the page again and goes on.
 */
import { hostname } from "node:os";
import { secretFieldKind } from "./browser-signin.js";
import { isCardLabel } from "./secret-fields.js";

/** Why a step is handed to the user: a sign-in, a payment / checkout, a final submit button, or the person took the mouse or keyboard (human-yield.ts). */
export type TakeoverKind = "login" | "payment" | "submit" | "human";

/** One browser step, as the take-over check sees it. */
export interface TakeoverStep {
  /** The tool's name, e.g. browser_click. */
  tool: string;
  /** The tab's address (or the address the step opens). */
  url?: string;
  /** What it acts on, from the last read or snapshot: `button "Place order" (ref e12)`. */
  target?: string;
}

/** One desktop-app step (computer control), as the take-over check sees it. */
export interface DesktopTakeoverStep {
  /** The tool's name, e.g. computer_type. */
  tool: string;
  /** What the tool does there (its `action`): `expand` of computer_invoke, `middle_click` of computer_mouse. */
  verb?: string;
  /** The app's name, for the sentence. */
  app?: string;
  /** The window title in front. */
  window?: string;
  /** The control it acts on, from the window's tree: `Edit "Password"`, `Button "Pay now"`. */
  target?: string;
  /** The key or shortcut of computer_key and computer_hold_key. */
  keys?: string;
  /** What computer_type writes: a line break or a space presses the focused button. */
  text?: string;
}

/** The take-over decision: why, and one English sentence for the model and the log. */
export interface TakeoverDecision {
  kind: TakeoverKind;
  reason: string;
  /** The step is in a desktop app (computer control), not a browser. */
  desktop?: true;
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
 * Whether a host is this computer (a dev server): its own pages never pause. A `.local` name is any device on the home
 * network (a router, a NAS, a neighbour's shop kiosk), so only this computer's own one counts.
 *
 * @param host - The host without its port, lower case.
 * @param own - This computer's name.
 */
export function isThisComputer(host: string, own: string = hostname()): boolean {
  if (host === "localhost" || host === "0.0.0.0" || host === "[::1]" || /^127(\.\d{1,3}){3}$/.test(host) || host.endsWith(".localhost")) return true;
  return host.endsWith(".local") && host === `${own.toLowerCase().replace(/\.local$/, "")}.local`;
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
  if (host && isThisComputer(host)) return undefined;
  const where = host || "this page";
  // The field itself, whatever the page: a password or code field is a sign-in, a card field a payment.
  if (secretFieldKind(step.target)) return { kind: "login", reason: `${where}: this is a password or code field, so the user signs in themselves.` };
  if (isCardLabel(step.target)) return { kind: "payment", reason: `${where}: this is a payment-card field, so the user fills it themselves.` };
  if (host && (LOGIN_HOST.test(host) || LOGIN_PATH.test(path))) return { kind: "login", reason: `${where} is a sign-in page, so the user signs in themselves.` };
  if (host && (PAYMENT_HOST.test(host.replace(/\.+$/, "")) || PAYMENT_PATH.test(path))) return { kind: "payment", reason: `${where} is a payment or checkout page, so the user does this step themselves.` };
  if (isFinalButton(step.target)) return { kind: "submit", reason: `${step.target!.replace(/\s*\(ref [^)]*\)$/, "")} is the final step of a form (pay, order, confirm, submit or delete), so the user presses it themselves.` };
  return undefined;
}

/** The card's one line (notifications, the log), in English; the card shows its own Hebrew / English words. * @param monitor - The monitor's number (1, 2, 3…) the window is on, when the computer has several.
 */
export function takeoverQuestion(d: TakeoverDecision, site: string, monitor?: number): string {
  return `Waiting for you to take over on ${site}${monitor ? ` (on monitor ${monitor})` : ""}: ${d.kind === "login" ? "sign in" : d.kind === "payment" ? "do the payment step" : d.kind === "human" ? "finish what you are doing" : "press the final button"} yourself, then press Continue.`;
}

/**
 * What the model gets back after a take-over pause. Its command never ran.
 *
 * @param d - The take-over decision.
 * @param answer - The card's answer: `continue…`, `cancel`, `(timed out)`, a Stop note, or undefined when no one can
 *   be asked (an unattended run, a helper).
 */
export function takeoverResult(d: TakeoverDecision, answer: string | undefined): string {
  const work = d.desktop ? "computer" : "browser";
  const head = `TAKE-OVER: ${d.reason} Your command did not run and nothing was typed or clicked.`;
  if (answer === undefined) return `${head} Stop the ${work} work here: tell the user which step is waiting for them and ask them to tell you when it is done.`;
  if (d.kind === "human" && answer.startsWith("continue")) return `${head} The user is done with the mouse and keyboard and gives the computer back: take a new screenshot (computer_screenshot), since the screen may have changed, and go on from what it shows (do this step again if it is still needed).`;
  if (d.kind === "human" && answer !== "(timed out)") return `${head} The user keeps the computer: stop the computer work, tell the user where you stopped, and ask them to tell you when to go on.`;
  if (answer === "continue:auto") return `${head} The ${d.desktop ? "window" : "page"} moved on by itself (the user did the step): read the ${d.desktop ? "screen again (computer_screenshot)" : "page again (browser_snapshot or browser_read)"} and go on from what it shows. Do not repeat this step.`;
  if (answer.startsWith("continue")) return `${head} The user took over and says they are done: read the ${d.desktop ? "screen again (computer_screenshot)" : "page again (browser_snapshot or browser_read)"} and go on from what it shows. Do not repeat this step.`;
  if (answer === "(timed out)") return `${head} The user did not take over within 10 minutes. Stop the ${work} work, tell the user where you stopped, and ask them to tell you when they have done this step.`;
  return `${head} The user chose not to do this step now: do not try it again. Go on with what works without it, or tell the user what you could not do.`;
}

/** Desktop tools that send input. Screenshots, zoom, scrolling and opening an app never pause. */
const DESKTOP_INPUT_TOOLS = new Set(["computer_click", "computer_mouse", "computer_invoke", "computer_type", "computer_set_value", "computer_key", "computer_hold_key", "computer_batch"]);
/** The ones that press what is under them; the others type. */
const DESKTOP_PRESS_TOOLS = new Set(["computer_click", "computer_mouse", "computer_invoke"]);
/** Actions of the press tools that press nothing: opening a menu, moving the focus, letting go of the mouse. */
const DESKTOP_NO_PRESS = new Set(["focus", "expand", "collapse", "up", "middle_click"]);
/** Controls that are pressed, not filled: `Button "Show password"` is not a password field, a list row not a button. */
const DESKTOP_PRESSABLE = /^\s*(button|splitbutton|menuitem|hyperlink)\s+"/i;
/** Keys that only move around: allowed on any screen. */
const DESKTOP_MOVE_KEYS = /^(tab|shift\+tab|esc|escape|up|down|left|right|home|end|pageup|pagedown|page_up|page_down|alt\+tab)$/i;
/** Keys that press the focused button (a dialog's default is its confirm button). */
const DESKTOP_PRESS_KEYS = /(^|\+)\s*((kp_)?enter|return|space)$/i;
/** Typed text that presses it too: a line break is sent as Enter, and only spaces press like the Space key. */
const DESKTOP_PRESS_TEXT = /[\r\n]|^ +$/;
/** Window titles of a sign-in screen (English and Hebrew), the same words the browser check uses for pages. */
const DESKTOP_LOGIN_TITLE = /(password|passcode|sign[ -]?in|log[ -]?in|2fa|two-factor|verification code|סיסמ|התחבר|כניסה לחשבון|קוד אימות)/i;
/** A control's name that takes a password or code (UI Automation names, `Edit "Password"`). */
const DESKTOP_SECRET_FIELD = /pass(word|code|phrase)|\bpin\b|\botp\b|one.?time|2fa|סיסמ|קוד אימות/i;
/** Window titles of a payment or final-confirm screen. */
const DESKTOP_PAYMENT_TITLE = /(bank|payment|checkout|credit card|paypal|wallet|billing|confirm (order|purchase|payment)|תשלום|כרטיס אשראי|בנק|אישור (הזמנה|תשלום|רכישה))/i;

/** A dialog or window titled like a final step (confirm, delete, buy, transfer, submit), English and Hebrew. */
const DESKTOP_FINAL_TITLE = /^\s*(confirm\b|delete\b|remove\b|uninstall\b|erase\b|buy\b|purchase\b|place (your )?order|complete (the )?(order|purchase)|transfer\b|send (money|payment)|submit\b|מחק|מחיק|הסר|אישור|אשר\b|קנה|רכישה|העבר|שלח (כסף|תשלום)|הגש)/i;

/** Whether a window title looks like a final-step dialog (confirm, delete, buy, transfer, submit). */
export function isFinalTitle(title: string | undefined): boolean {
  return !!title && DESKTOP_FINAL_TITLE.test(title);
}

/**
 * The same check for a desktop app (computer control): typing or pressing keys in a sign-in or payment window, a
 * password or card field, or pressing a final button (pay, buy, confirm, delete) by the mouse or by its ref is the
 * user's own step. Pure.
 *
 * @param step - The tool, the app, the window title and the control.
 * @returns The take-over decision, or undefined for a normal step.
 */
export function classifyDesktopTakeover(step: DesktopTakeoverStep): TakeoverDecision | undefined {
  if (!DESKTOP_INPUT_TOOLS.has(step.tool)) return undefined;
  const presses = DESKTOP_PRESS_TOOLS.has(step.tool);
  if (presses && DESKTOP_NO_PRESS.has(step.verb ?? "")) return undefined;
  const where = step.app || "this app";
  const pressable = DESKTOP_PRESSABLE.test(step.target ?? "");
  if (!pressable && (secretFieldKind(step.target) || DESKTOP_SECRET_FIELD.test(step.target?.replace(/^[^"]*/, "") ?? ""))) return { kind: "login", desktop: true, reason: `${where}: this is a password or code field, so the user signs in themselves.` };
  if (!pressable && isCardLabel(step.target)) return { kind: "payment", desktop: true, reason: `${where}: this is a payment-card field, so the user fills it themselves.` };
  if (presses && pressable && isFinalButton(step.target?.replace(DESKTOP_PRESSABLE, 'button "'))) return { kind: "submit", desktop: true, reason: `${step.target} in ${where} is the final step (pay, order, confirm, submit or delete), so the user presses it themselves.` };
  // A batch carries no control name per step, so a final-step window (Confirm, Delete, Buy…) pauses the whole batch.
  if (step.tool === "computer_batch" && isFinalTitle(step.window)) return { kind: "submit", desktop: true, reason: `${where} ("${step.window}") is a final-step window (confirm, delete, buy, transfer or submit), and a batch cannot name the button it presses, so the user does this step themselves.` };
  // Enter or Space in a final-step window presses its button, the same as a click on it.
  const pressKey =
    ((step.tool === "computer_key" || step.tool === "computer_hold_key") && DESKTOP_PRESS_KEYS.test(step.keys?.trim() ?? "")) ||
    (step.tool === "computer_type" && DESKTOP_PRESS_TEXT.test(step.text ?? ""));
  if (pressKey && isFinalTitle(step.window)) return { kind: "submit", desktop: true, reason: `${where} ("${step.window}") is a final-step window (confirm, delete, buy, transfer or submit) and this key presses its button, so the user does this step themselves.` };
  if (!presses && step.window) {
    if (DESKTOP_LOGIN_TITLE.test(step.window)) return { kind: "login", desktop: true, reason: `${where} ("${step.window}") is a sign-in screen, so the user signs in themselves.` };
    if (DESKTOP_PAYMENT_TITLE.test(step.window)) return { kind: "payment", desktop: true, reason: `${where} ("${step.window}") is a payment screen, so the user does this step themselves.` };
  }
  return undefined;
}

/** Whether keys only move around (Tab, arrows, Escape): never a take-over by themselves. */
export function isMoveKeys(keys: string | undefined): boolean {
  return !!keys && DESKTOP_MOVE_KEYS.test(keys.trim());
}

/** Whether a window title is still a sign-in or payment screen. */
export function isSensitiveTitle(title: string | undefined): boolean {
  return !!title && (DESKTOP_LOGIN_TITLE.test(title) || DESKTOP_PAYMENT_TITLE.test(title));
}

/**
 * The words on a control, without its type and ref: `button "Place order" (ref e7)` gives `Place order`.
 *
 * @param target - The control's label from the last read, snapshot or tree.
 */
export function controlName(target: string | undefined): string | undefined {
  return /"([^"\n]+)"/.exec(target ?? "")?.[1]?.trim() || undefined;
}

/**
 * JavaScript that tells whether a page still shows a button or link with this name: true, false, or null while the page
 * loads. It only reads (no click, no focus), follows open shadow roots, and gives back nothing but the answer.
 *
 * @param name - The button's words ({@link controlName}).
 */
export function controlProbe(name: string): string {
  return `((want) => {
  if (document.readyState !== "complete") return null;
  const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim().toLowerCase();
  const w = norm(want);
  const roots = [document];
  for (let i = 0; i < roots.length && i < 200; i++) {
    for (const e of roots[i].querySelectorAll("*")) {
      if (e.shadowRoot) roots.push(e.shadowRoot);
      if (!e.matches("button,a,input[type=submit],input[type=button],input[type=image],[role=button],[role=link],[role=menuitem]")) continue;
      if (!e.getClientRects().length) continue;
      if ([e.getAttribute("aria-label"), e.innerText, e.tagName === "INPUT" ? e.value : "", e.title, e.getAttribute("alt")].some((t) => norm(t).includes(w))) return true;
    }
  }
  return false;
})(${JSON.stringify(name.slice(0, 60))})`;
}

/** Origin and path: a query or fragment changing is not the page moving on. */
function pageKey(where: string): string {
  try {
    const u = new URL(where);
    return `${u.origin}${u.pathname}`;
  } catch {
    return where;
  }
}

/**
 * Auto-continue watch for a take-over card: polls where the user is (a page address or a window title) and resolves
 * `true` once it moved away from where the card started and is no longer a sensitive screen. A final button (pay,
 * delete…) often leaves the address or title as it was, so with `present` the watch also ends when that button was seen
 * and is then missing in two reads in a row (one read may fall between two drawings of the page). Resolves `false`
 * when the card was answered first (the signal).
 *
 * @param peek - Reads the page address or window title now.
 * @param from - What it was when the card started.
 * @param sensitive - Whether a value is still a sensitive place (a sign-in or payment page, a sign-in window).
 * @param signal - Ends the watch.
 * @param pollMs - How often.
 * @param present - Whether the button of the step is still there; undefined when that cannot be read now.
 */
export async function watchMovedOn(peek: () => Promise<string | undefined>, from: string, sensitive: (now: string) => boolean, signal: AbortSignal, pollMs = 2500, present?: () => Promise<boolean | undefined>): Promise<boolean> {
  const start = pageKey(from);
  let seen = false;
  let missing = 0;
  while (!signal.aborted) {
    await new Promise<void>((r) => {
      const done = () => {
        clearTimeout(t);
        signal.removeEventListener("abort", done);
        r();
      };
      const t = setTimeout(done, pollMs);
      signal.addEventListener("abort", done, { once: true });
    });
    if (signal.aborted) return false;
    const now = await peek().catch(() => undefined);
    if (now && pageKey(now) !== start && !sensitive(now)) return true;
    if (!present) continue;
    const there = await present().catch(() => undefined);
    if (there) seen = true;
    missing = there === false && seen ? missing + 1 : 0;
    if (missing >= 2 && !signal.aborted && !(now && sensitive(now))) return true;
  }
  return false;
}
