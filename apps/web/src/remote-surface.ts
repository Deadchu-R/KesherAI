/**
 * Remote control of the PC as a chat surface: the `remote_control_status` chat tool's result opens a card in the
 * message (on or off, how many monitors, Open) and a panel with the same page as `#/remote` (the monitor picker, the
 * live picture, taps or trackpad, keys; RemoteSurface.tsx). The page acts by itself through `/api/remote-desktop/*`
 * (the PIN or approval, the 15-minute idle end and the bar on the PC are the server's, as on the page). No React and
 * no network here, so it is tested on its own.
 */
import type { ResultExtra } from "./surfaces";

/** The surface data kind (and item kind) the `remote_control_status` chat tool sets. */
export const REMOTE_DATA_KIND = "remote-control";

/**
 * The item a `remote_control_status` step opens.
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step succeeded.
 * @param extra - The step's surface data (`{ kind: "remote-control", data: { at, monitors } }`).
 * @returns The item, or undefined when the step is not one.
 */
export function remoteFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "remote_control_status" || !ok || extra?.surface?.kind !== REMOTE_DATA_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown; monitors?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  if (at === undefined) return undefined;
  const monitors = typeof raw?.monitors === "number" && Number.isFinite(raw.monitors) ? Math.min(16, Math.max(0, Math.round(raw.monitors))) : 0;
  return { kind: REMOTE_DATA_KIND, id: `remote-control-${at}`, title: "Remote control", data: JSON.stringify({ at, monitors }) };
}

/**
 * The card's second line: the state of the page (from `/api/remote-desktop`) and how many monitors the tool saw.
 *
 * @param st - The status (undefined while it loads or when the PC did not answer).
 * @param monitors - The monitors the tool counted.
 * @param he - Hebrew.
 */
export function remoteCardLine(st: { enabled: boolean; hasPin: boolean; active: boolean } | undefined, monitors: number, he: boolean): string {
  const mons = monitors > 1 ? (he ? ` · ${monitors} מסכים` : ` · ${monitors} monitors`) : "";
  if (!st) return he ? "בודק…" : "Checking…";
  if (st.active) return (he ? "הטלפון שולט עכשיו" : "The phone is in control now") + mons;
  if (!st.enabled) return (he ? "כבוי. מפעילים בהגדרות במחשב" : "Off. Switch it on in Settings on the PC") + mons;
  if (!st.hasPin) return (he ? "דרוש קוד. קובעים אותו במחשב" : "Needs a PIN. Set it on the PC") + mons;
  return (he ? "מוכן: מסך חי עם בחירת מסך" : "Ready: live screen with a monitor picker") + mons;
}
