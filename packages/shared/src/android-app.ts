/**
 * The Android app's own address (architecture audit Q8).
 *
 * The app's start screen used to run at `http://localhost`, the same origin as any web server on port 80 of the
 * computer, so the computer had to trust that origin. The app now serves its pages over https at a name of its own
 * (Capacitor's `server.hostname`), under the reserved `.invalid` top-level domain: no real site can ever have it,
 * and the web view answers it from inside the app without asking the network. Keep it equal to
 * `apps/android/capacitor.config.json` (a test checks).
 */
export const ANDROID_APP_HOST = "app.kesherai.invalid";

/** The Android app's origin, as its pages send it in `Origin` and `location.origin`. */
export const ANDROID_APP_ORIGIN = `https://${ANDROID_APP_HOST}`;

/**
 * Whether an address is the Android app's own origin (with or without a trailing slash), as the computer's
 * interface and the hub page receive it in `?app=`.
 *
 * @param value - The address to check.
 * @returns True only for the app's exact origin.
 */
export function isAndroidAppOrigin(value: string | null | undefined): value is string {
  return value === ANDROID_APP_ORIGIN || value === `${ANDROID_APP_ORIGIN}/`;
}
