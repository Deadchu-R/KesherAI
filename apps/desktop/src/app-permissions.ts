/**
 * Which web permissions KesherAI's own window session grants (architecture audit Q5). Without a handler Electron grants
 * every request, so this is an allow-list: only what KesherAI's pages use, everything else denied (and logged by
 * main.ts, so a feature that needs one more shows up in main.log).
 *
 * The browser pane and other computers' windows have their own sessions and their own rules (browser-pane.ts,
 * computers.ts); this list is for the default session: the main window and the game, text helper, lens and dictation
 * windows.
 */

/**
 * Granted only to KesherAI's own address (a frame whose URL is on it, including plugin editors served from it):
 * - `media`: the microphone (dictation, voice mode, the meeting and study recorders, the sound editor) and the camera
 *   (avatar camera, `openCamera` in mic-access.ts).
 * - `display-capture`: the meeting and study recorders take the call's sound through getDisplayMedia.
 * - `clipboard-read`: paste in the sheets page and the blueprint canvas (navigator.clipboard.readText).
 * - `fileSystem`: the editor plugins' "Save as" (showSaveFilePicker in their open-file.js).
 */
export const APP_ONLY_PERMISSIONS: ReadonlySet<string> = new Set(["media", "display-capture", "clipboard-read", "fileSystem"]);

/**
 * Granted to any frame in the session:
 * - `fullscreen`: the media viewer, slides, study video and remote viewer, and the YouTube lecture embed
 *   (StudyVideoLecture.tsx), whose frame is on YouTube's address.
 * - `clipboard-sanitized-write`: the Copy buttons (clipboard.ts) and rich copy in the docs page; write-only.
 */
export const ANY_FRAME_PERMISSIONS: ReadonlySet<string> = new Set(["fullscreen", "clipboard-sanitized-write"]);

/**
 * The origin of an address, or "" when it has none (an opaque `null` origin, `about:blank`, a broken URL).
 *
 * @param url - A URL or an origin.
 */
export function originOf(url: string | undefined): string {
  if (!url) return "";
  try {
    const o = new URL(url).origin;
    return o === "null" ? "" : o;
  } catch {
    return "";
  }
}

/**
 * Whether KesherAI's window session grants a permission request or check.
 *
 * @param permission - Electron's permission name (`media`, `notifications`, `geolocation`…).
 * @param from - The requesting frame's URL (a request's `details.requestingUrl`) or origin (a check's
 *   `requestingOrigin`).
 * @param appOrigins - KesherAI's own addresses (the local server; in development also the dev server's).
 * @returns True to grant; false for anything not on the lists, and for an app-only permission asked by another address.
 */
export function allowPermission(permission: string, from: string | undefined, appOrigins: readonly string[]): boolean {
  if (ANY_FRAME_PERMISSIONS.has(permission)) return true;
  if (!APP_ONLY_PERMISSIONS.has(permission)) return false;
  const origin = originOf(from);
  return !!origin && appOrigins.some((a) => originOf(a) === origin);
}
