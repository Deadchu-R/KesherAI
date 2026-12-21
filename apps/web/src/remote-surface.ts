/**
 * Remote control of the PC as a chat surface: the `remote_control_status` chat tool's result opens a card in the
 * message (on or off, how many monitors, Open) and a panel with the same page as `#/remote` (the monitor picker, the
 * live picture, taps or trackpad, keys; RemoteSurface.tsx). The page acts by itself through `/api/remote-desktop/*`
 * (the PIN or approval, the 15-minute idle end and the bar on the PC are the server's, as on the page). No React and
 * no network here, so it is tested on its own.
 */
import type { ResultExtra } from "./surfaces";

/** The chat tools whose result opens the remote-control card: the status, and the "Faster capture" status, switch and measurement. */
export const REMOTE_TOOLS: readonly string[] = ["remote_control_status", "remote_capture_status", "remote_capture_set", "remote_capture_measure"];

/** The surface data kind (and item kind) the `remote_control_status` chat tool sets. */
export const REMOTE_DATA_KIND = "remote-control";

/**
 * The item a `remote_control_status` or `remote_capture_*` step opens.
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step succeeded.
 * @param extra - The step's surface data (`{ kind: "remote-control", data: { at, monitors } }`).
 * @returns The item, or undefined when the step is not one.
 */
export function remoteFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (!REMOTE_TOOLS.includes(tool) || !ok || extra?.surface?.kind !== REMOTE_DATA_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown; monitors?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  if (at === undefined) return undefined;
  const monitors = typeof raw?.monitors === "number" && Number.isFinite(raw.monitors) ? Math.min(16, Math.max(0, Math.round(raw.monitors))) : 0;
  return { kind: REMOTE_DATA_KIND, id: `remote-control-${at}`, title: "Remote control", data: JSON.stringify({ at, monitors }) };
}

/** What the card reads from `GET /api/remote-desktop` (`screens`: the last picture was black or found no monitor). */
export type RemoteCardStatus = { enabled: boolean; hasPin: boolean; active: boolean; screens?: "off" | "none" };

/** The key the remote page keeps this tab's session token under (RemotePage.tsx). */
export const REMOTE_TOKEN_KEY = "kesher.remoteDesktop";

/**
 * Whether the compact card offers "Wake the screen" (board RemoteWakeNote, chat-card variant): only while a session is
 * on, its last picture was black, and this tab holds that session's token (the wake needs it; another device only
 * sees the status and "Open viewer").
 *
 * @param st - The status (undefined while it loads).
 * @param token - This tab's session token, if any.
 */
export function cardCanWake(st: RemoteCardStatus | undefined, token: string | null | undefined): boolean {
  return !!st?.active && st.screens === "off" && !!token;
}

/**
 * The model the "continue on a cloud model meanwhile" button switches the chat to: none when the chat already runs
 * on a cloud model, else the first non-local model of the list (the list holds only the connected ones).
 *
 * @param models - The chat models (id, name, location).
 * @param currentId - The chat's model id.
 * @returns The model to switch to, or undefined.
 */
export function pickCloudModel<T extends { id: string; location: string }>(models: readonly T[], currentId: string): T | undefined {
  if (models.some((m) => m.id === currentId && m.location !== "local")) return undefined;
  return models.find((m) => m.location !== "local");
}

/**
 * The card's second line: the state of the page (from `/api/remote-desktop`) and how many monitors the tool saw.
 *
 * @param st - The status (undefined while it loads or when the PC did not answer).
 * @param monitors - The monitors the tool counted.
 * @param he - Hebrew.
 */
export function remoteCardLine(st: RemoteCardStatus | undefined, monitors: number, he: boolean): string {
  const mons = monitors > 1 ? (he ? ` · ${monitors} מסכים` : ` · ${monitors} monitors`) : "";
  if (!st) return he ? "בודק…" : "Checking…";
  if (st.active && st.screens === "off") return he ? "מסכי המחשב כבויים · שומר עליו ער בזמן הצפייה" : "The computer's screens are off · Keeping it awake while you watch";
  if (st.active && st.screens === "none") return he ? "לא נמצא מסך במחשב. הצפייה מנסה שוב" : "No screen found on the computer. The viewer keeps trying";
  if (st.active) return (he ? "הטלפון שולט עכשיו" : "The phone is in control now") + mons;
  if (!st.enabled) return (he ? "כבוי. מפעילים בהגדרות במחשב" : "Off. Switch it on in Settings on the PC") + mons;
  if (!st.hasPin) return (he ? "דרוש קוד. קובעים אותו במחשב" : "Needs a PIN. Set it on the PC") + mons;
  return (he ? "מוכן: מסך חי עם בחירת מסך" : "Ready: live screen with a monitor picker") + mons;
}
