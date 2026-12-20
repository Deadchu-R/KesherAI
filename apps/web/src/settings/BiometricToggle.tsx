import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale } from "../i18n";

/**
 * Settings → Phone: fingerprint / device-lock confirmation for high-risk asks (on by default). A dangerous command, a
 * sensitive step or screen control approved from the phone asks for the phone's own biometric or lock first. Only this
 * computer can change it.
 */
export function BiometricToggle() {
  const [on, setOn] = useState<boolean | null>(null);
  const he = getLocale() === "he";
  useEffect(() => {
    void api<{ phoneBiometric?: boolean }>("/api/settings").then((s) => setOn(s.phoneBiometric !== false), () => undefined);
  }, []);
  if (on === null) return null;
  return (
    <>
      <label className="check">
        <input type="checkbox" checked={on} onChange={(e) => void api("/api/settings", { method: "PUT", body: { phoneBiometric: e.target.checked } }).then(() => setOn(e.target.checked), () => undefined)} />
        {he ? "בקשות מסוכנות: לאשר מהטלפון רק אחרי טביעת אצבע או נעילת מכשיר" : "Risky asks: approve from the phone only after fingerprint or device lock"}
      </label>
      <p className="muted small" dir="auto" style={{ overflowWrap: "anywhere" }}>
        {he ? "חל על פקודה מסוכנת, שלב רגיש ושליטה במסך. דחייה לא מבקשת אימות." : "Applies to a dangerous command, a sensitive step and screen control. Deny never asks."}
      </p>
    </>
  );
}
