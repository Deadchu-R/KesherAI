/**
 * "Install on watch" (Settings → Watch): the words and small pure helpers for the guided install of the KesherAI
 * Wear OS app from the phone. The steps run in the phone app's native plugin (KesherWearInstall,
 * apps/android/plugins/notify/.../wearinstall); this file only says what each step and each problem means, in plain
 * Hebrew and English. One step per screen, in this order.
 */

/** The steps, in the native plugin's order (InstallFlow.Step). */
export const WEAR_STEPS = ["WATCH", "DEVELOPER", "NETWORK", "WIRELESS", "PAIR", "INSTALL", "FINISH"] as const;
export type WearStep = (typeof WEAR_STEPS)[number];

/** Problem codes from the plugin (Problem.java). */
export type WearProblem =
  | "OLD_PHONE" | "NO_APK_IN_BUILD" | "NOT_ON_WIFI" | "UNREACHABLE" | "WRONG_CODE" | "PAIRING_CLOSED" | "NOT_PAIRED"
  | "AUTH_DENIED" | "DROPPED" | "OTHER_SIGNATURE" | "NO_SPACE" | "DOWNGRADE" | "OLD_WATCH" | "VERSION_MISMATCH" | "OTHER";

/** What the plugin reports (its "state" event and every call's answer). */
export interface WearState {
  step: WearStep;
  status: "IDLE" | "WORKING" | "DONE" | "ERROR";
  problem?: WearProblem;
  detail?: string;
  percent: number;
  askOnWatch: boolean;
  /** True after the APK was sent, while the phone reads the installed version back from the watch. Absent on older phone builds. */
  verifying?: boolean;
  /** The version the watch reported after the install ("0.6.610 (412)"); "" when it could not be read. */
  verifiedVersion?: string;
  canNext: boolean;
  canBack: boolean;
  revision: number;
  watchName?: string;
  watchChecked: boolean;
  phoneOnWifi: boolean;
  /** True when a VPN is on (it can hide the home network from the watch search). Absent on older phone builds. */
  phoneVpn?: boolean;
  /** The same-network hint code (NetworkHint on the phone): OK, NO_WIFI, VPN_ON, NO_WIFI_VPN, OTHER_SUBNET. */
  networkHint?: "OK" | "NO_WIFI" | "VPN_ON" | "NO_WIFI_VPN" | "OTHER_SUBNET";
  /** The hint's words in Hebrew and English (empty when OK). */
  networkHintText?: { he: string; en: string };
  paired: boolean;
  installed: boolean;
  pairAddress: string;
  connectAddress: string;
  /** True when the KesherAI watch app answered over the Wear Data Layer (unknown when absent). */
  watchAppFound?: boolean;
  /** The watch app's versionCode on the watch: -1 not installed, -2 unknown (read while installing). */
  watchVersion: number;
  phoneSupported: boolean;
  bundled: { available: boolean; versionCode: number; versionName: string };
}

/** A Hebrew / English pair. */
export type Words = readonly [he: string, en: string];

/** One step's screen: a title, what to do (numbered), and plain warnings. */
export interface StepCopy {
  title: Words;
  how: readonly Words[];
  warn: readonly Words[];
}

/** The text of every step. Watch menu names are given in English too, as most watches show them that way. */
export const STEP_COPY: Record<WearStep, StepCopy> = {
  WATCH: {
    title: ["השעון שלך", "Your watch"],
    how: [
      ["KesherAI מחפש שעון Wear OS שמצומד לטלפון הזה.", "KesherAI looks for a Wear OS watch paired with this phone."],
      ["השעון צריך להיות דלוק, קרוב לטלפון ומחובר אליו באפליקציית Wear OS / Galaxy Wearable.", "The watch should be on, near the phone and connected to it in the Wear OS / Galaxy Wearable app."],
    ],
    warn: [
      ["רק Wear OS 3 ומעלה (Galaxy Watch 4 ומעלה, Pixel Watch ועוד). אפל, גרמין ופיטביט לא יכולים להתקין כך.", "Wear OS 3 or newer only (Galaxy Watch 4 and later, Pixel Watch and others). Apple Watch, Garmin and Fitbit cannot install apps this way."],
      ["כדאי סוללה מעל 30% בשעון, או להשאיר אותו על המטען: ההתקנה מחזיקה את ה-Wi-Fi שלו עסוק.", "Charge the watch above 30%, or keep it on the charger: installing keeps its Wi-Fi busy."],
    ],
  },
  DEVELOPER: {
    title: ["אפשרויות מפתח בשעון", "Developer options on the watch"],
    how: [
      ["בשעון: הגדרות > מערכת > אודות > גרסאות (בחלק מהשעונים: \"Software information\").", "On the watch: Settings > System > About > Versions (on some watches: \"Software information\")."],
      ["להקיש 7 פעמים על \"Build number\" עד שמופיע \"You are now a developer\".", "Tap \"Build number\" 7 times until \"You are now a developer\" appears."],
      ["Galaxy Watch עם Wear OS 4 / 5 (One UI Watch): הגדרות > אודות השעון > מידע על התוכנה > \"Software version\", 7 הקשות.", "Galaxy Watch on Wear OS 4 / 5 (One UI Watch): Settings > About watch > Software information > \"Software version\", 7 taps."],
    ],
    warn: [
      ["זה לא משנה כלום בעצמו. בסוף נכבה את זה שוב.", "This changes nothing by itself. You will turn it off again at the end."],
    ],
  },
  NETWORK: {
    title: ["אותה רשת Wi-Fi", "Same Wi-Fi"],
    how: [
      ["בשעון: הגדרות > קישוריות > Wi-Fi, ולהתחבר לאותה רשת שהטלפון מחובר אליה.", "On the watch: Settings > Connectivity > Wi-Fi, and join the same network as this phone."],
    ],
    warn: [
      ["שעונים מכבים Wi-Fi כדי לחסוך סוללה ועוברים לבלוטות' דרך הטלפון. להשאיר את ה-Wi-Fi של השעון דלוק עד הסוף.", "Watches turn Wi-Fi off to save battery and use Bluetooth through the phone. Keep the watch's Wi-Fi on until the end."],
      ["רשת אורחים, מלון או עבודה חוסמת לרוב מכשירים זה מזה. עדיף ה-Wi-Fi של הבית.", "Guest, hotel or office Wi-Fi often blocks devices from seeing each other. Use your home Wi-Fi."],
      ["שום דבר לא יוצא מהרשת: הטלפון מדבר עם השעון ישירות.", "Nothing leaves your network: the phone talks to the watch directly."],
    ],
  },
  WIRELESS: {
    title: ["ניפוי באגים אלחוטי", "Wireless debugging"],
    how: [
      ["בשעון: הגדרות > אפשרויות מפתח > להפעיל \"ADB debugging\".", "On the watch: Settings > Developer options > turn on \"ADB debugging\"."],
      ["להפעיל גם \"Wireless debugging\" (בשעונים ישנים: \"Debug over Wi-Fi\") ולאשר \"Allow\" על הרשת הזאת.", "Turn on \"Wireless debugging\" too (older watches: \"Debug over Wi-Fi\") and tap \"Allow\" for this network."],
      ["ב-Wear OS 4 / 5 \"Wireless debugging\" מופיע רק אחרי ש-\"ADB debugging\" דלוק, ומתחתיו \"Pair new device\".", "On Wear OS 4 / 5, \"Wireless debugging\" appears only after \"ADB debugging\" is on, with \"Pair new device\" under it."],
    ],
    warn: [
      ["כל עוד זה דלוק, מי שברשת ומקבל קוד צימוד מהשעון יכול לשלוט בו. נכבה את זה בסוף.", "While it is on, someone on this Wi-Fi who gets a pairing code from the watch could control it. You will turn it off at the end."],
    ],
  },
  PAIR: {
    title: ["צימוד עם קוד", "Pair with a code"],
    how: [
      ["בשעון, במסך Wireless debugging: \"Pair new device\". מופיעים קוד של 6 ספרות וכתובת (IP ופורט).", "On the watch, in Wireless debugging: \"Pair new device\". It shows a 6-digit code and an address (IP and port)."],
      ["להקליד כאן את הקוד. הכתובת מתמלאת לבד כשהטלפון מוצא את השעון; אם לא, להקליד אותה כמו שהיא בשעון.", "Type the code here. The address fills in by itself when the phone finds the watch; if not, type it as the watch shows it."],
    ],
    warn: [
      ["להשאיר את מסך השעון דלוק: כשהוא נרדם מסך הקוד נסגר והקוד כבר לא עובד.", "Keep the watch screen on: when it sleeps, the code screen closes and the code stops working."],
      ["כל פתיחה של \"Pair new device\" נותנת קוד חדש.", "Every time \"Pair new device\" opens, the code changes."],
    ],
  },
  INSTALL: {
    title: ["התקנת אפליקציית השעון", "Install the watch app"],
    how: [
      ["הכתובת למטה היא זו שבראש מסך Wireless debugging בשעון (\"IP address & Port\"), לא של מסך הצימוד.", "The address below is the one at the top of the watch's Wireless debugging screen (\"IP address & Port\"), not the pairing one."],
      ["להקיש \"התקנה\". זה לוקח בערך דקה.", "Tap \"Install\". It takes about a minute."],
    ],
    warn: [
      ["לא לצאת מהמסך הזה ולהשאיר את השעון ער עד שכתוב שזה הסתיים.", "Do not leave this screen, and keep the watch awake until it says done."],
      ["אפליקציית השעון חתומה באותו מפתח כמו אפליקציית הטלפון, אז עדכונים מותקנים מעליה ושומרים את הנתונים שלה.", "The watch app is signed with the same key as this phone app, so updates install over it and keep its data."],
    ],
  },
  FINISH: {
    title: ["הסתיים", "Done"],
    how: [
      ["KesherAI מותקן בשעון ונפתח בו עכשיו.", "KesherAI is on the watch and opens there now."],
      ["בשעון: הגדרות > אפשרויות מפתח: לכבות \"Wireless debugging\" ו-\"ADB debugging\". אפשר לכבות גם את אפשרויות המפתח עצמן.", "On the watch: Settings > Developer options: turn off \"Wireless debugging\" and \"ADB debugging\". You can turn Developer options off too."],
    ],
    warn: [
      ["להשאיר ניפוי באגים דלוק מרוקן סוללה ומשאיר דלת פתוחה ברשת.", "Leaving debugging on drains the battery and leaves a door open on the network."],
      ["לעדכון בעתיד: לחזור למסך הזה ולהקיש \"להתקין שוב / לעדכן\". את הצימוד לא צריך לעשות שוב.", "To update later: come back here and tap \"Install again / update\". No need to pair again."],
    ],
  },
};

/** Each problem in plain words, with what to do next. */
export const PROBLEM_COPY: Record<WearProblem, Words> = {
  OLD_PHONE: ["צריך אנדרואיד 10 ומעלה בטלפון.", "This needs Android 10 or newer on the phone."],
  NO_APK_IN_BUILD: ["בגרסה הזאת של אפליקציית הטלפון אין את אפליקציית השעון. לעדכן את KesherAI בטלפון ולנסות שוב.", "This phone build has no watch app inside. Update the KesherAI phone app and try again."],
  NOT_ON_WIFI: ["הטלפון לא מחובר ל-Wi-Fi. לחבר אותו לאותה רשת של השעון.", "This phone is not on Wi-Fi. Connect it to the same Wi-Fi as the watch."],
  UNREACHABLE: ["השעון לא ענה בכתובת הזאת. לבדוק את המספרים במסך השעון, ששניהם באותה רשת ושמסך השעון דלוק.", "The watch did not answer at that address. Check the numbers on the watch screen, that both are on the same Wi-Fi, and that the watch screen is on."],
  WRONG_CODE: ["הקוד לא התאים. הקוד משתנה בכל פתיחה של \"Pair new device\": לפתוח שוב בשעון ולהקליד את הקוד החדש.", "The code did not match. It changes every time \"Pair new device\" opens: open it again on the watch and type the new code."],
  PAIRING_CLOSED: ["השעון סגר את מסך הצימוד. לפתוח שוב \"Pair new device\" ולהשתמש בקוד ובכתובת החדשים.", "The watch closed the pairing screen. Open \"Pair new device\" again and use the new code and address."],
  NOT_PAIRED: ["השעון עוד לא מכיר את הטלפון הזה. קודם צימוד.", "The watch does not know this phone yet. Pair first."],
  AUTH_DENIED: ["השעון לא אישר את הטלפון. לנסות שוב ולהקיש \"Allow\" בשעון (עם \"Always allow\").", "The watch did not allow this phone. Try again and tap \"Allow\" on the watch (tick \"Always allow\")."],
  DROPPED: ["החיבור נפל, לרוב כי מסך השעון כבה או שה-Wi-Fi התחלף. להעיר את השעון ולנסות שוב; ההתקנה מתחילה מחדש בבטחה.", "The connection dropped, usually because the watch screen went off or the Wi-Fi switched. Wake the watch and try again; the install starts over safely."],
  OTHER_SIGNATURE: ["בשעון יש אפליקציית KesherAI ממקור אחר (חתומה במפתח אחר). להסיר אותה בשעון (הגדרות > אפליקציות) ולהתקין שוב.", "The watch has a KesherAI app from another source (a different signing key). Uninstall it on the watch (Settings > Apps), then install again."],
  NO_SPACE: ["אין מספיק מקום בשעון. להסיר אפליקציה או מוזיקה ולנסות שוב.", "Not enough space on the watch. Remove an app or some music, then try again."],
  DOWNGRADE: ["בשעון כבר יש גרסה חדשה יותר של KesherAI. אין מה לעשות.", "The watch already has a newer KesherAI. Nothing to do."],
  OLD_WATCH: ["מערכת השעון ישנה מ-Wear OS 3, ואפליקציית השעון לא יכולה לרוץ עליה.", "The watch runs a system older than Wear OS 3; the KesherAI watch app cannot run on it."],
  VERSION_MISMATCH: ["השעון אמר שההתקנה הצליחה, אבל הגרסה שמותקנת בו היא לא זו שנשלחה. להעיר את השעון ולנסות שוב.", "The watch said the install worked, but the version on it is not the one that was sent. Wake the watch and try again."],
  OTHER: ["קרה משהו לא צפוי. הפרטים למטה; אפשר לנסות שוב.", "Something unexpected happened. The details are below; you can try again."],
};

/** Picks the language. */
export function pick(w: Words, he: boolean): string {
  return he ? w[0] : w[1];
}

/** The plain sentence for a problem code (unknown codes read as OTHER). */
export function problemText(p: string | undefined, he: boolean): string {
  if (!p) return "";
  return pick(PROBLEM_COPY[p as WearProblem] ?? PROBLEM_COPY.OTHER, he);
}

/** Keeps only digits (also Arabic-Indic ones a keyboard may send), at most six. */
export function cleanCode(s: string): string {
  return Array.from(s.normalize("NFKC"))
    .map((c) => {
      const d = "٠١٢٣٤٥٦٧٨٩".indexOf(c);
      return d >= 0 ? String(d) : c;
    })
    .filter((c) => c >= "0" && c <= "9")
    .join("")
    .slice(0, 6);
}

/**
 * What the address box keeps WHILE the user types: only spaces are dropped, so a "." or ":" typed last stays (the
 * box is controlled; cutting the last character here made "192.168.1." and "192.168.1.5:" impossible to type).
 * An Arabic comma or a comma from a numeric keyboard stands for the dot.
 */
export function typingAddress(s: string): string {
  return s.replace(/\s+/g, "").replace(/[,،]/g, ".").replace(/[：﹕]/g, ":");
}

/** Trims an "ip:port" the user typed, when it is used (not while typing): spaces and a trailing dot are dropped. */
export function cleanAddress(s: string): string {
  return typingAddress(s).replace(/[.,]+$/, "");
}

/** True for a literal private / link-local "ip:port" (the plugin checks the same before connecting). */
export function isLocalAddress(s: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/.exec(cleanAddress(s));
  if (!m) return false;
  const [a = 0, b = 0, c = 0, d = 0, port = 0] = m.slice(1).map(Number);
  if ([a, b, c, d].some((x) => x > 255) || port < 1 || port > 65535) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** One line on what the install will do: install, update from one build to another, or already current. */
export function versionLine(s: Pick<WearState, "bundled" | "watchVersion">, he: boolean): string {
  const name = s.bundled.versionName || String(s.bundled.versionCode);
  if (!s.bundled.available) return pick(PROBLEM_COPY.NO_APK_IN_BUILD, he);
  if (s.watchVersion >= 0 && s.watchVersion === s.bundled.versionCode) return he ? `בשעון כבר יש את הגרסה הזאת (${name}).` : `The watch already has this version (${name}).`;
  if (s.watchVersion > s.bundled.versionCode) return pick(PROBLEM_COPY.DOWNGRADE, he);
  if (s.watchVersion >= 0) return he ? `עדכון בשעון לגרסה ${name}.` : `Updates the watch to ${name}.`;
  return he ? `גרסת השעון שבטלפון: ${name}.` : `Watch app in this phone: ${name}.`;
}

/** One row of the version comparison: a label and its value. */
export interface VersionRow {
  label: string;
  value: string;
}

/**
 * The bundled-vs-watch comparison shown above the install button: what this phone carries, what the watch has, and
 * after an install the version the watch confirmed.
 *
 * @param s the plugin's state (only the version fields are read)
 * @param he true for Hebrew
 * @returns two or three rows; the watch row says "not installed" (-1) or "unknown" (-2, or installed with no number)
 */
export function versionRows(
  s: Pick<WearState, "bundled" | "watchVersion" | "watchAppFound" | "verifiedVersion">,
  he: boolean,
): VersionRow[] {
  const phone = !s.bundled.available
    ? (he ? "אין" : "None")
    : s.bundled.versionName ? `${s.bundled.versionName} (${s.bundled.versionCode})` : String(s.bundled.versionCode);
  let watch: string;
  if (s.watchVersion >= 0) watch = String(s.watchVersion);
  else if (s.watchVersion === -1 && !s.watchAppFound) watch = he ? "לא מותקן" : "Not installed";
  else watch = s.watchAppFound ? (he ? "מותקן, גרסה לא ידועה" : "Installed, version unknown") : (he ? "לא ידוע" : "Unknown");
  const rows: VersionRow[] = [
    { label: he ? "בטלפון" : "In this phone", value: phone },
    { label: he ? "בשעון" : "On the watch", value: watch },
  ];
  if (s.verifiedVersion) rows.push({ label: he ? "נבדק אחרי ההתקנה" : "Checked after install", value: s.verifiedVersion });
  return rows;
}

/**
 * A plain diagnostics summary the user can copy into a bug report or a chat: step, status, problem, network and
 * versions. Addresses, codes and the watch name are left out on purpose (they identify the home network and device).
 *
 * @param s the plugin's state
 * @returns English lines (support reads them; the screen itself stays in the user's language)
 */
export function diagnosticsText(s: WearState): string {
  const lines = [
    "KesherAI watch install diagnostics",
    `step: ${s.step} (${s.status})`,
    `problem: ${s.problem ?? "none"}`,
    `phone supported: ${s.phoneSupported ? "yes" : "no"}`,
    `phone on Wi-Fi: ${s.phoneOnWifi ? "yes" : "no"}${s.phoneVpn ? ", VPN on" : ""}`,
    `network hint: ${s.networkHint ?? "n/a"}`,
    `watch found: ${s.watchName ? "yes" : s.watchChecked ? "no" : "not checked"}; watch app answered: ${s.watchAppFound === undefined ? "n/a" : s.watchAppFound ? "yes" : "no"}`,
    `paired: ${s.paired ? "yes" : "no"}; installed: ${s.installed ? "yes" : "no"}`,
    ...versionRows(s, false).map((r) => `${r.label}: ${r.value}`),
  ];
  if (s.detail) lines.push(`detail: ${s.detail.replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/g, "<address>").slice(0, 500)}`);
  return lines.join("\n");
}

/**
 * The install step's status line: connecting, sending with a percentage, checking the version, or done (with the
 * version the watch confirmed). Empty when there is nothing to say.
 *
 * @param s the plugin's state (only the install fields are read)
 * @param he true for Hebrew
 */
export function installStatusLine(
  s: Pick<WearState, "status" | "percent" | "verifying" | "verifiedVersion" | "installed">,
  he: boolean,
): string {
  if (s.status === "WORKING") {
    if (s.verifying) return he ? "בודק בשעון שהגרסה הנכונה הותקנה…" : "Checking the installed version on the watch…";
    if (s.percent > 0) return he ? `שולח… ${s.percent}%` : `Sending… ${s.percent}%`;
    return he ? "מתחבר לשעון…" : "Connecting to the watch…";
  }
  if (s.status === "DONE" && s.installed) {
    const v = s.verifiedVersion ?? "";
    if (v) return he ? `הותקן בשעון ונבדק: גרסה ${v}.` : `Installed on the watch and checked: version ${v}.`;
    return he ? "הותקן בשעון." : "Installed on the watch.";
  }
  return "";
}
