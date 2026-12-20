import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiError } from "../api";
import { getLocale, he$ } from "../i18n";

/**
 * Phone confirmation for high-risk asks (the server decides which asks, `GET .../approvals/:id/confirm`). On the phone
 * Approve first asks for the device's fingerprint, face or lock (the platform authenticator: Android BiometricPrompt
 * with the device-credential fallback), so a stray tap cannot approve. There is no number to pick. The computer itself
 * is never asked. Deny never asks.
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What the server says about one ask. */
interface ConfirmInfo {
  required: boolean;
  /** Settings › Phone › block high-risk approvals: this HIGH-risk ask is approved on the computer only (Deny here). */
  phoneBlocked?: boolean;
}

/** What a card gets from {@link usePhoneConfirm}. */
export interface PhoneConfirm {
  /** Approve must stay off (never: the prompt itself is the gate). */
  blocked: boolean;
  /** The card shows Deny only: a HIGH-risk ask on the phone while the "block high-risk approvals" setting is on. */
  denyOnly: boolean;
  /** The note to show above the buttons (empty when nothing is needed). */
  panel: ReactNode;
  /** Call before sending an Approve: resolves true when the owner confirmed (or no confirmation is needed). */
  confirm: () => Promise<boolean>;
  /** Pass an error of the approval's POST: shows why the server refused. */
  fail: (err: unknown) => void;
}

/** Asks the device for its biometric / device lock. Resolves "ok", "cancel", or "unsupported" (no prompt available here). */
async function devicePrompt(): Promise<"ok" | "cancel" | "unsupported"> {
  const cred = typeof navigator !== "undefined" ? navigator.credentials : undefined;
  if (!cred || typeof window === "undefined" || !window.isSecureContext || typeof PublicKeyCredential === "undefined") return "unsupported";
  try {
    const rnd = (n: number) => crypto.getRandomValues(new Uint8Array(n));
    await cred.create({
      publicKey: {
        challenge: rnd(32),
        rp: { name: "KesherAI", id: location.hostname },
        user: { id: rnd(16), name: "approval", displayName: "Approval" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required" },
        timeout: 60000,
      },
    });
    return "ok";
  } catch (e) {
    return e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "AbortError") ? "cancel" : "unsupported";
  }
}

/**
 * The phone-confirmation state of one waiting ask.
 *
 * @param convId - The conversation.
 * @param requestId - The ask.
 * @param pending - Whether the ask still waits (nothing is asked after it was answered).
 * @returns The gate state, the note to show, the confirm step and an error hook.
 */
export function usePhoneConfirm(convId: string, requestId: string, pending: boolean): PhoneConfirm {
  const [info, setInfo] = useState<ConfirmInfo>({ required: false });
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const armed = useRef(false);
  useEffect(() => {
    if (!pending) return;
    let on = true;
    // An older computer without this route answers 404: nothing to confirm.
    api<ConfirmInfo>(`/api/conversations/${convId}/approvals/${requestId}/confirm`).then((i) => on && setInfo(i)).catch(() => undefined);
    return () => {
      on = false;
    };
  }, [convId, requestId, pending]);
  const denyOnly = !!info.phoneBlocked;
  const confirm = async () => {
    if (!info.required) return true;
    setErr("");
    const r = await devicePrompt();
    if (r === "ok") return true;
    if (r === "cancel") {
      setErr(L("האישור בוטל. לא אושר.", "Confirmation cancelled. Not approved."));
      return false;
    }
    // This browser cannot show the prompt (no secure page): a second, deliberate tap confirms instead.
    if (armed.current) return true;
    armed.current = true;
    setNote(L("אין כאן טביעת אצבע או נעילת מכשיר. לחצו שוב על האישור כדי לאשר.", "No fingerprint or device lock here. Tap Approve again to confirm."));
    return false;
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
  } else if (info.required) {
    panel = (
      <p className="nm-box small" role="note" dir="auto" style={{ overflowWrap: "anywhere" }}>
        {note || L("בקשה מסוכנת: האישור יבקש טביעת אצבע או נעילת מכשיר.", "Risky ask: Approve will ask for your fingerprint or device lock.")}
      </p>
    );
  }
  if (err) panel = <>{panel}<p className="error small nm-err" role="alert" dir="auto">{err}</p></>;
  return { blocked: denyOnly, denyOnly, panel, confirm, fail };
}
