import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "../api";
import { getLocale, he$ } from "../i18n";

/**
 * High-risk asks on the phone (Dec 20, replaces the number match: no number is picked any more). The server says
 * (`GET /api/conversations/:id/approvals/:requestId/match`) whether this ask is HIGH risk and comes from another device;
 * then Approve first asks the phone's own fingerprint, face or device lock (the native `KesherLlm.unlock`, Android
 * BiometricPrompt with the device-credential fallback), so a stray tap cannot approve. Deny never asks. Where there is
 * no native lock (a browser, the watch's own screen) nothing extra is asked. Settings › Phone turns it off.
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What the server says about one ask. */
interface MatchInfo {
  /** Approve first asks the phone's lock. */
  biometric?: boolean;
  /** Settings › Phone › block high-risk approvals: this HIGH-risk ask is approved on the computer only (Deny here). */
  phoneBlocked?: boolean;
}

/** What a card gets from {@link usePhoneConfirm}. */
export interface PhoneConfirm {
  /** Approve must stay off (this ask is approved on the computer only). */
  blocked: boolean;
  /** The card shows Deny only: a HIGH-risk ask on the phone while the "block high-risk approvals" setting is on. */
  denyOnly: boolean;
  /** Call before sending Approve; resolves false when the phone's lock was cancelled or failed (do not send then). */
  confirm: () => Promise<boolean>;
  /** The note to show above the buttons (empty when nothing is asked). */
  panel: ReactNode;
  /** Pass an error of the approval's POST: shows why the server refused. */
  fail: (err: unknown) => void;
}

type NativeLock = { unlock?: () => Promise<void> };
const nativeLock = (): NativeLock | undefined => (window as unknown as { Capacitor?: { Plugins?: { KesherLlm?: NativeLock } } }).Capacitor?.Plugins?.KesherLlm;

/**
 * The phone-confirm state of one waiting ask.
 *
 * @param convId - The conversation.
 * @param requestId - The ask.
 * @param pending - Whether the ask still waits (nothing is asked after it was answered).
 * @returns The gate for the Approve button, the note to show, the lock prompt and an error hook.
 */
export function usePhoneConfirm(convId: string, requestId: string, pending: boolean): PhoneConfirm {
  const [info, setInfo] = useState<MatchInfo>({});
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!pending) return;
    let on = true;
    // An older computer without this route answers 404: nothing extra is asked.
    api<MatchInfo>(`/api/conversations/${convId}/approvals/${requestId}/match`).then((i) => on && setInfo(i)).catch(() => undefined);
    return () => {
      on = false;
    };
  }, [convId, requestId, pending]);
  const denyOnly = !!info.phoneBlocked;
  const confirm = async () => {
    setErr("");
    const lock = nativeLock();
    if (!info.biometric || !lock?.unlock) return true;
    try {
      await lock.unlock();
      return true;
    } catch {
      setErr(L("לא אושר בנעילת הטלפון: הבקשה עדיין מחכה.", "The phone lock was not confirmed: the ask still waits."));
      return false;
    }
  };
  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.status === 403 && (e.body as { desktopOnly?: boolean } | undefined)?.desktopOnly) setErr(L("אישור פעולה מסוכנת רק מהמחשב", "High-risk steps are approved on the computer only"));
  };
  let panel: ReactNode = null;
  if (denyOnly) {
    panel = (
      <p className="nm-box small" role="note" dir="auto" style={{ overflowWrap: "anywhere" }}>
        {L("אישור פעולה מסוכנת רק מהמחשב", "High-risk steps are approved on the computer only")}
      </p>
    );
  } else if (info.biometric) {
    panel = (
      <p className="nm-box small" role="note" dir="auto" style={{ overflowWrap: "anywhere" }}>
        {L("בקשה מסוכנת: האישור יבקש טביעת אצבע, פנים או נעילת מסך.", "Risky ask: approving asks for your fingerprint, face or screen lock.")}
      </p>
    );
  }
  if (err) panel = <>{panel}<p className="error small nm-err" role="alert" dir="auto">{err}</p></>;
  return { blocked: denyOnly, denyOnly, confirm, panel, fail };
}
