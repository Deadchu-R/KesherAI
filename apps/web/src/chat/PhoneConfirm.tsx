import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "../api";
import { getLocale, he$ } from "../i18n";

/**
 * Phone confirmation for high-risk asks (the server decides which asks). There is no number to pick: Approve is
 * one tap, and then the phone's own fingerprint, face or screen lock must say yes (Android BiometricPrompt with the
 * device credential as fallback, the app's `KesherLlm.unlock`). Settings › Phone has a switch (on by default).
 * On the computer itself, and in a browser without the phone app, nothing is asked.
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What the server says about one ask (`GET /api/conversations/:id/approvals/:requestId/match`). */
interface ConfirmInfo {
  /** This ask needs the phone's biometric/device-lock check before Approve. */
  required: boolean;
  /** Settings › Phone › block high-risk approvals: this HIGH-risk ask is approved on the computer only (Deny here). */
  phoneBlocked?: boolean;
}

/** What a card gets from {@link usePhoneConfirm}. */
export interface PhoneConfirm {
  /** Approve must stay off (never now: kept so the cards keep one gate). */
  blocked: boolean;
  /** The card shows Deny only: a HIGH-risk ask on the phone while the "block high-risk approvals" setting is on. */
  denyOnly: boolean;
  /** Add to the approval's POST body (nothing now). */
  body: Record<string, never>;
  /** The panel to show above the buttons (empty when nothing is needed). */
  panel: ReactNode;
  /** Call before an Approve is sent: asks the phone's lock when needed. False means it was cancelled: send nothing. */
  confirm: () => Promise<boolean>;
  /** Pass an error of the approval's POST: shows why the server refused. */
  fail: (err: unknown) => void;
}

/** The phone app's native lock, when this page runs inside it. */
function nativeUnlock(): (() => Promise<void>) | undefined {
  const p = (window as unknown as { Capacitor?: { Plugins?: { KesherLlm?: { unlock?: () => Promise<void> } } } }).Capacitor?.Plugins?.KesherLlm;
  return p?.unlock ? () => p.unlock!() : undefined;
}

/**
 * The confirmation state of one waiting ask.
 *
 * @param convId - The conversation.
 * @param requestId - The ask.
 * @param pending - Whether the ask still waits (nothing is asked after it was answered).
 * @returns The gate, the panel to show, the confirm step and an error hook.
 */
export function usePhoneConfirm(convId: string, requestId: string, pending: boolean): PhoneConfirm {
  const [info, setInfo] = useState<ConfirmInfo>({ required: false });
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!pending) return;
    let on = true;
    // An older computer without this route answers 404: nothing needed.
    api<ConfirmInfo>(`/api/conversations/${convId}/approvals/${requestId}/match`).then((i) => on && setInfo(i)).catch(() => undefined);
    return () => {
      on = false;
    };
  }, [convId, requestId, pending]);
  const denyOnly = !!info.phoneBlocked;
  const confirm = async () => {
    setErr("");
    const unlock = info.required ? nativeUnlock() : undefined;
    if (!unlock) return true;
    try {
      await unlock();
      return true;
    } catch {
      setErr(L("האישור בוטל: לא אושר.", "Not confirmed: nothing was approved."));
      return false;
    }
  };
  const fail = (e: unknown) => {
    if (!(e instanceof ApiError)) return;
    if (e.status === 403 && (e.body as { desktopOnly?: boolean } | undefined)?.desktopOnly) setErr(L("אישור פעולה מסוכנת רק מהמחשב", "High-risk steps are approved on the computer only"));
  };
  let panel: ReactNode = null;
  if (denyOnly) {
    panel = (
      <p className="nm-box small" role="note" dir="auto" style={{ overflowWrap: "anywhere" }}>
        {L("אישור פעולה מסוכנת רק מהמחשב", "High-risk steps are approved on the computer only")}
      </p>
    );
  } else if (info.required && nativeUnlock()) {
    panel = (
      <p className="nm-box small" role="note" dir="auto" style={{ overflowWrap: "anywhere" }}>
        {L("בקשה מסוכנת: האישור יבקש טביעת אצבע, פנים או נעילת מסך.", "Risky ask: approving asks for your fingerprint, face or screen lock.")}
      </p>
    );
  }
  if (err) panel = <>{panel}<p className="error small nm-err" role="alert" dir="auto">{err}</p></>;
  return { blocked: denyOnly, denyOnly, body: {}, panel, confirm, fail };
}
