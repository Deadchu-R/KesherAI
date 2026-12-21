/**
 * The 1-minute Android compatibility self-check shown in Recovery & repair, as pure functions:
 * the Android API level (from the Android version in the user agent), the focus warning for API 31-33 vs 34+,
 * and the default denylist of banking/payment apps that automation must never touch.
 */

/** Package-name prefixes of banking and payment apps that automation is blocked from by default. */
export const DEFAULT_DENYLIST: readonly string[] = [
  "com.google.android.apps.walletnfcrel",
  "com.google.android.apps.nbu.paisa",
  "com.paypal",
  "com.venmo",
  "com.squareup.cash",
  "com.revolut",
  "com.bankhapoalim",
  "com.ideomobile.hapoalim",
  "com.leumi",
  "com.discount",
  "com.mizrahi",
  "il.co.mizrahi",
  "com.cal.android",
  "com.isracard",
  "com.max.android",
  "com.bitbit",
  "com.payboxapp",
  "com.chase",
  "com.wf.wellsfargomobile",
  "com.bankofamerica",
  "com.citi",
  "com.barclays",
  "com.monzo",
];

/**
 * Says whether automation may not touch an app.
 *
 * @param pkg Android package name
 * @param extra extra denylisted prefixes added by the user
 * @returns true when the package equals or sits under a denylisted prefix
 */
export function isDenied(pkg: string, extra: readonly string[] = []): boolean {
  const p = pkg.trim().toLowerCase();
  if (!p) return false;
  return [...DEFAULT_DENYLIST, ...extra].some((d) => {
    const x = d.trim().toLowerCase();
    return !!x && p.startsWith(x);
  });
}

const API_BY_RELEASE: Record<number, number> = { 12: 31, 13: 33, 14: 34, 15: 35, 16: 36 };

/**
 * Reads the Android API level from a user agent.
 *
 * @param ua navigator.userAgent
 * @returns the API level (12 maps to 31, 13 to 33, 14 to 34, ...), or null when it is not Android or unknown
 */
export function androidApiLevel(ua: string): number | null {
  const m = /Android (\d+)/.exec(ua);
  if (!m) return null;
  const rel = Number(m[1]);
  if (rel < 12) return 30;
  return API_BY_RELEASE[rel] ?? (rel > 16 ? 36 + (rel - 16) : null);
}

/** The focus warning for the API level: 31-33 needs extra care, 34+ the standard flow, lower is unsupported. */
export function focusWarning(api: number | null): [string, string] | null {
  if (api === null) return null;
  if (api < 31) return ["אנדרואיד ישן מ-12: האוטומציה לא נתמכת.", "Android older than 12: automation is not supported."];
  if (api <= 33) return ["API 31–33: מיקוד המסך עלול ללכת לאיבוד כשהמסך כבוי; שמרו את המסך דלוק בזמן אוטומציה.", "API 31–33: screen focus can be lost while the screen is off; keep the screen on during automation."];
  return null;
}
