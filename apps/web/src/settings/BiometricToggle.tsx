import { useState } from "react";
import { biometricSetting, setBiometricSetting } from "../chat/biometric";
import { getLocale } from "../i18n";

/**
 * Settings → Phone: fingerprint / face unlock before "Allow once" on this phone. High risk is on by default, medium is
 * off. The phone's own PIN is the fallback when it has no biometrics. The choice is kept on this phone only.
 */
export function BiometricToggle() {
  const he = getLocale() === "he";
  const [high, setHigh] = useState(biometricSetting("high"));
  const [medium, setMedium] = useState(biometricSetting("medium"));
  return (
    <>
      <label className="check">
        <input type="checkbox" checked={high} onChange={(e) => { setBiometricSetting("high", e.target.checked); setHigh(e.target.checked); }} />
        {he ? "בקשות מסוכנות: אישור בטביעת אצבע או זיהוי פנים בטלפון" : "Risky asks: confirm with fingerprint or face on this phone"}
      </label>
      <label className="check">
        <input type="checkbox" checked={medium} onChange={(e) => { setBiometricSetting("medium", e.target.checked); setMedium(e.target.checked); }} />
        {he ? "בקשות בסיכון בינוני: גם כן בטביעת אצבע" : "Medium-risk asks: also confirm with fingerprint"}
      </label>
      <p className="muted small" dir="auto" style={{ overflowWrap: "anywhere" }}>
        {he ? "אם אין בטלפון טביעת אצבע, נשתמש בקוד הנעילה של המכשיר. ההגדרה נשמרת בטלפון הזה בלבד." : "Without a fingerprint the phone's own lock PIN is used. This setting is kept on this phone only."}
      </p>
    </>
  );
}
