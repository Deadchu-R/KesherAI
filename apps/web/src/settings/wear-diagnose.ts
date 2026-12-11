/**
 * "Install on watch": the decisions behind the screen, as pure functions (no React, no plugin):
 * - what the install button should offer, from the bundled APK version and the version on the watch;
 * - for each known failure, a plain diagnosis and the recovery actions the screen shows as buttons;
 * - the "turn wireless debugging off" reminder shown after a successful install (battery and security).
 * The words live here too, in Hebrew and English (see wear-install.ts for the step texts).
 */
import { PROBLEM_COPY, pick, type WearProblem, type WearState, type Words } from "./wear-install";

/** What the install step offers. */
export type InstallAction = "unavailable" | "install" | "update" | "upToDate" | "newerOnWatch";

/**
 * Compares the APK carried by the phone with what the watch has and says what to offer.
 *
 * @param s.bundled the APK inside (or cached by) the phone app
 * @param s.watchVersion the watch app's versionCode: -1 not installed, -2 unknown
 * @param s.watchAppFound true when the watch app answered over the Data Layer (installed, version unknown)
 * @returns install (nothing there), update (older there, or there with an unknown version), upToDate, newerOnWatch,
 *   or unavailable (no APK in this phone build)
 */
export function installAction(s: Pick<WearState, "bundled" | "watchVersion" | "watchAppFound">): InstallAction {
  if (!s.bundled.available || s.bundled.versionCode <= 0) return "unavailable";
  if (s.watchVersion >= 0) {
    if (s.watchVersion === s.bundled.versionCode) return "upToDate";
    return s.watchVersion > s.bundled.versionCode ? "newerOnWatch" : "update";
  }
  return s.watchAppFound ? "update" : "install";
}

/** The button (or badge) text for each action. */
export const ACTION_COPY: Record<InstallAction, Words> = {
  unavailable: ["אין אפליקציית שעון בטלפון", "No watch app in this phone"],
  install: ["התקנה", "Install"],
  update: ["עדכון", "Update"],
  upToDate: ["מעודכן", "Up to date"],
  newerOnWatch: ["בשעון גרסה חדשה יותר", "Newer on the watch"],
};

/** True when the action means a button press would send the APK (Install / Update). */
export function actionSends(a: InstallAction): boolean {
  return a === "install" || a === "update";
}

/** What a recovery button does (the screen maps each to plugin calls). */
export type RecoveryAction =
  /** Clear the error and try the same step again. */
  | "retry"
  /** Clear the error, empty the code box and wait for a new code from the watch. */
  | "newCode"
  /** Clear the error and go back to the pairing step. */
  | "pairAgain"
  /** Clear the error and check the phone's Wi-Fi again. */
  | "checkNetwork"
  /** Clear the error and empty the address box so the newly found (or typed) address is used. */
  | "fixAddress"
  /** Start the guide over from the first step. */
  | "restart";

/** One recovery button. */
export interface Recovery {
  action: RecoveryAction;
  label: Words;
}

/** A failure explained: what happened, an optional extra hint, and what to press next (the first is the main one). */
export interface Diagnosis {
  problem: WearProblem;
  cause: string;
  hint: string;
  recovery: Recovery[];
}

const R: Record<RecoveryAction, Words> = {
  retry: ["לנסות שוב", "Try again"],
  newCode: ["להקליד קוד חדש", "Type a new code"],
  pairAgain: ["לצמד שוב", "Pair again"],
  checkNetwork: ["לבדוק את ה-Wi-Fi שוב", "Check Wi-Fi again"],
  fixAddress: ["לתקן את הכתובת", "Fix the address"],
  restart: ["להתחיל מההתחלה", "Start over"],
};

/** The recovery buttons for each problem, main one first (none for problems the phone cannot fix). */
const RECOVERY: Record<WearProblem, readonly RecoveryAction[]> = {
  OLD_PHONE: [],
  NO_APK_IN_BUILD: [],
  NOT_ON_WIFI: ["checkNetwork"],
  UNREACHABLE: ["fixAddress", "retry"],
  WRONG_CODE: ["newCode"],
  PAIRING_CLOSED: ["newCode"],
  NOT_PAIRED: ["pairAgain"],
  AUTH_DENIED: ["retry", "pairAgain"],
  DROPPED: ["retry"],
  OTHER_SIGNATURE: ["retry"],
  NO_SPACE: ["retry"],
  DOWNGRADE: [],
  OLD_WATCH: [],
  VERSION_MISMATCH: ["retry", "restart"],
  OTHER: ["retry", "restart"],
};

/** Extra words for "connection refused": the watch is there, but nothing listens on that port. */
export const REFUSED_HINT: Words = [
  "השעון ענה אבל סירב לחיבור בפורט הזה: לרוב ניפוי באגים אלחוטי כבוי, או שהפורט השתנה (הוא משתנה בכל הפעלה). לפתוח בשעון את מסך Wireless debugging ולהעתיק את \"IP address & Port\" מחדש.",
  "The watch answered but refused that port: usually wireless debugging is off, or the port changed (it changes every time it is turned on). Open Wireless debugging on the watch and copy \"IP address & Port\" again.",
];

/** Extra words when VERSION_MISMATCH happens: what to try if retrying does not help. */
export const MISMATCH_HINT: Words = [
  "אם זה חוזר: להסיר את KesherAI בשעון (הגדרות > אפליקציות) ולהתקין מההתחלה.",
  "If it happens again: uninstall KesherAI on the watch (Settings > Apps) and install from the start.",
];

/**
 * True when the plugin's technical detail says the TCP connection was refused (ECONNREFUSED): the address is
 * right but the port is closed.
 *
 * @param detail the plugin's detail line ("ConnectException: … ECONNREFUSED (Connection refused)")
 */
export function isConnectionRefused(detail: string | undefined): boolean {
  return !!detail && /ECONNREFUSED|connection refused/i.test(detail);
}

/** Problems a wrong network can cause, so the same-network hint is worth showing with them. */
const NETWORK_PROBLEMS: ReadonlySet<WearProblem> = new Set(["NOT_ON_WIFI", "UNREACHABLE", "DROPPED"]);

/**
 * Explains a failure for the screen: the plain cause, an extra hint (connection refused, the phone's network hint,
 * a repeated version mismatch) and the recovery buttons. Unknown codes read as OTHER.
 *
 * @param s the plugin's state (problem, detail and the network hint are read)
 * @param he true for Hebrew
 * @returns null when there is no error
 */
export function diagnose(
  s: Pick<WearState, "status" | "problem" | "detail" | "networkHint" | "networkHintText">,
  he: boolean,
): Diagnosis | null {
  if (s.status !== "ERROR" || !s.problem) return null;
  const problem: WearProblem = s.problem in PROBLEM_COPY ? s.problem : "OTHER";
  const hints: string[] = [];
  if (problem === "UNREACHABLE" && isConnectionRefused(s.detail)) hints.push(pick(REFUSED_HINT, he));
  if (NETWORK_PROBLEMS.has(problem) && s.networkHint && s.networkHint !== "OK" && s.networkHintText) {
    hints.push(he ? s.networkHintText.he : s.networkHintText.en);
  }
  if (problem === "VERSION_MISMATCH") hints.push(pick(MISMATCH_HINT, he));
  return {
    problem,
    cause: pick(PROBLEM_COPY[problem], he),
    hint: hints.filter(Boolean).join(" "),
    recovery: RECOVERY[problem].map((action) => ({ action, label: R[action] })),
  };
}

/** The reminder after a successful install: turn debugging off again (title, steps, why). */
export const DEBUG_OFF_REMINDER = {
  title: ["חשוב: לכבות ניפוי באגים בשעון", "Important: turn debugging off on the watch"] as Words,
  steps: [
    ["בשעון: הגדרות > אפשרויות מפתח.", "On the watch: Settings > Developer options."],
    ["לכבות \"Wireless debugging\" ואחר כך \"ADB debugging\".", "Turn off \"Wireless debugging\", then \"ADB debugging\"."],
    ["אפשר לכבות גם את אפשרויות המפתח עצמן (המתג למעלה).", "You can turn Developer options off too (the switch at the top)."],
  ] as readonly Words[],
  why: ["דלוק, הוא מרוקן סוללה ומשאיר את השעון פתוח לחיבור מהרשת. לעדכון הבא מדליקים שוב לכמה דקות.", "Left on, it drains the battery and leaves the watch open to connections from the network. For the next update, turn it on again for a few minutes."] as Words,
};

/**
 * The reminder as one short line (for small notes, like the saved-watch card after an update).
 *
 * @param he true for Hebrew
 */
export function debugOffLine(he: boolean): string {
  return he
    ? "עכשיו לכבות בשעון \"Wireless debugging\" ו-\"ADB debugging\" (הגדרות > אפשרויות מפתח): חוסך סוללה וסוגר את הדלת ברשת."
    : "Now turn off \"Wireless debugging\" and \"ADB debugging\" on the watch (Settings > Developer options): saves battery and closes the door on the network.";
}
