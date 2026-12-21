/**
 * Mobile automation guard (spec: docs/MOBILE_AUTOMATION.md; research r-20261220-25): before each autonomous step on a
 * phone, one pure check decides whether the step may run. Three rules, decided by code, never by the model:
 *
 * - App denylist: some apps (banks, wallets, password managers, the phone's own settings) are never driven.
 * - Step cap: a run stops after a configured number of autonomous steps and asks to go on.
 * - Hand-off detector: a screen that is a sign-in, a code / password field or a payment page halts the run and the
 *   user is asked, in the foreground, to take over (the same idea as takeover.ts for the browser and desktop).
 */

/** Why a step did not run. */
export type MobileHaltKind = "denied-app" | "step-cap" | "login" | "payment";

/** The owner's settings for phone automation. */
export interface MobileAutomationConfig {
  /** Package names (or prefixes ending in ".*") that are never driven. */
  appDenylist: readonly string[];
  /** The most autonomous steps in one run before it asks to continue (1..500). */
  maxSteps: number;
}

/** What the phone's screen reader reports about the current screen. */
export interface MobileScreen {
  /** The app's package name, e.g. "com.android.chrome". */
  app: string;
  /** The window or activity title. */
  title?: string;
  /** Visible labels and hints of the screen's controls. */
  labels?: readonly string[];
  /** Whether any field on the screen is a password field (inputType password). */
  hasPasswordField?: boolean;
}

/** The guard's answer. */
export interface MobileStepDecision {
  /** run: go on; halt: do not run the step. */
  action: "run" | "halt";
  halt?: MobileHaltKind;
  /** One English sentence for the model and the log. */
  reason: string;
  /** A halt that must show the foreground approval prompt (hand-off and step cap), not a silent refusal. */
  prompt?: { kind: "handoff" | "continue"; text: string };
}

/** Built-in denylist: finance, password managers and the phone's own settings and security apps. */
export const DEFAULT_MOBILE_DENYLIST: readonly string[] = [
  "com.android.settings", "com.google.android.apps.walletnfcrel", "com.google.android.apps.nbu.paisa.user",
  "com.paypal.android.p2pmobile", "com.venmo", "com.coinbase.android", "com.binance.dev", "com.revolut.revolut",
  "il.co.mizrahi.*", "com.bnhp.*", "com.ideomobile.*", "com.onezero.*", "com.chase.*", "com.wf.wellsfargomobile",
  "com.bitwarden.*", "com.x8bit.bitwarden", "com.lastpass.*", "com.onepassword.*", "com.authy.authy",
  "com.google.android.apps.authenticator2", "com.android.vending",
];

export const DEFAULT_MOBILE_CONFIG: MobileAutomationConfig = { appDenylist: DEFAULT_MOBILE_DENYLIST, maxSteps: 25 };

/**
 * Cleans a stored config: unknown shapes fall back to the defaults, the step cap is clamped to 1..500, and the user's
 * denylist is added to the built-in one (the built-in entries cannot be removed).
 *
 * @param raw - Whatever was read from settings.
 */
export function normalizeMobileConfig(raw: unknown): MobileAutomationConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as { appDenylist?: unknown; maxSteps?: unknown };
  const extra = Array.isArray(r.appDenylist) ? r.appDenylist.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim().toLowerCase()) : [];
  const n = typeof r.maxSteps === "number" && Number.isFinite(r.maxSteps) ? Math.round(r.maxSteps) : DEFAULT_MOBILE_CONFIG.maxSteps;
  return { appDenylist: [...new Set([...DEFAULT_MOBILE_DENYLIST, ...extra])], maxSteps: Math.min(500, Math.max(1, n)) };
}

/**
 * Whether a package is on the denylist (exact name, or a prefix entry ending in ".*").
 *
 * @param app - The package name.
 * @param list - The denylist.
 */
export function isDeniedApp(app: string, list: readonly string[]): boolean {
  const a = app.trim().toLowerCase();
  return !!a && list.some((e) => {
    const x = e.trim().toLowerCase();
    return x.endsWith(".*") ? a === x.slice(0, -2) || a.startsWith(x.slice(0, -1)) : a === x;
  });
}

/** Sign-in words in a title or label (English and Hebrew). */
const LOGIN_WORDS = /(password|passcode|sign[ -]?in|log[ -]?in|2fa|two-factor|verification code|one-time|\botp\b|סיסמ|התחבר|כניסה לחשבון|קוד אימות)/i;
/** Payment words in a title or label (English and Hebrew). */
const PAYMENT_WORDS = /(credit card|card number|cvv|cvc|expiry|checkout|payment|pay now|place order|billing|תשלום|כרטיס אשראי|מספר כרטיס|בצע תשלום|לתשלום)/i;

/**
 * Detects a sign-in or payment screen. Pure.
 *
 * @param s - The screen.
 * @returns "login", "payment", or undefined for a normal screen.
 */
export function detectMobileHandoff(s: MobileScreen): "login" | "payment" | undefined {
  const texts = [s.title ?? "", ...(s.labels ?? [])];
  if (texts.some((t) => PAYMENT_WORDS.test(t))) return "payment";
  if (s.hasPasswordField || texts.some((t) => LOGIN_WORDS.test(t))) return "login";
  return undefined;
}

/**
 * Decides whether the next autonomous step may run.
 *
 * @param screen - The screen the step would act on.
 * @param stepsDone - Autonomous steps already run in this run.
 * @param config - The owner's settings.
 */
export function guardMobileStep(screen: MobileScreen, stepsDone: number, config: MobileAutomationConfig = DEFAULT_MOBILE_CONFIG): MobileStepDecision {
  if (isDeniedApp(screen.app, config.appDenylist))
    return { action: "halt", halt: "denied-app", reason: `${screen.app} is on the app denylist: KesherAI never drives it.` };
  const kind = detectMobileHandoff(screen);
  if (kind)
    return {
      action: "halt", halt: kind,
      reason: `${screen.app} shows a ${kind === "login" ? "sign-in" : "payment"} screen, so the user does this step themselves. Nothing was tapped or typed.`,
      prompt: { kind: "handoff", text: `Take over in ${screen.app}: ${kind === "login" ? "sign in" : "do the payment step"} yourself, then press Continue.` },
    };
  if (stepsDone >= config.maxSteps)
    return {
      action: "halt", halt: "step-cap",
      reason: `The run reached its step cap (${config.maxSteps}).`,
      prompt: { kind: "continue", text: `${stepsDone} steps done. Continue for ${config.maxSteps} more?` },
    };
  return { action: "run", reason: "Allowed." };
}
