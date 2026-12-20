import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale } from "../i18n";

/**
 * Settings → Phone: fingerprint or screen lock for high-risk asks (on by default). A dangerous command, a sensitive
 * step or screen control approved from the phone asks for the phone's own biometric (device lock as fallback).
 * Only this computer can change it.
 */
export function BiometricToggle() {
  const [on, setOn] = useState<boolean | null>(null);
  const he = getLocale() === "he";
  useEffect(() => {
    void api<{ biometricApproval?: boolean }>("/api/settings").then((s) => setOn(s.biometricApproval !== false), () => undefined);
  }, []);
  if (on === null) return null;
  return (
    <>
      <label className="check">
        <input type="checkbox" checked={on} onChange={(e) => void api("/api/settings", { method: "PUT", body: { biometricApproval: e.target.checked } }).then(() => setOn(e.target.checked), () => undefined)} />
        {he ? "בקשות מסוכנות: לבקש טביעת אצבע או נעילת מסך בטלפון לפני אישור" : "Risky asks: ask for fingerprint or screen lock on the phone before approving"}
      </label>
      <p className="muted small" dir="auto" style={{ overflowWrap: "anywhere" }}>
        {he ? "חל על פקודה מסוכנת, שלב רגיש ושליטה במסך. נעילת הטלפון היא החלופה אם אין טביעת אצבע." : "Applies to a dangerous command, a sensitive step and screen control. The phone's screen lock is the fallback when there is no fingerprint."}
      </p>
    </>
  );
}
