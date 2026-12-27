import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale } from "../i18n";
import { Switch } from "../ui/Switch";

/**
 * Settings → Phone: number match for high-risk asks (off by default since 0.6.668). A dangerous command, a sensitive step or screen
 * control approved from the phone needs the 2-digit code the computer shows. Only this computer can change it.
 */
export function NumberMatchToggle() {
  const [on, setOn] = useState<boolean | null>(null);
  const he = getLocale() === "he";
  useEffect(() => {
    void api<{ numberMatch?: boolean }>("/api/settings").then((s) => setOn(s.numberMatch === true), () => undefined);
  }, []);
  if (on === null) return null;
  return (
    <>
      <Switch checked={on} onChange={(on) => void api("/api/settings", { method: "PUT", body: { numberMatch: on } }).then(() => setOn(on), () => undefined)} label={he ? "בקשות מסוכנות: לאשר מהטלפון רק אחרי בחירת המספר שמוצג במחשב" : "Risky asks: approve from the phone only after picking the number shown on the computer"} />
      <p className="muted small" dir="auto" style={{ overflowWrap: "anywhere" }}>
        {he ? "חל על פקודה מסוכנת, שלב רגיש ושליטה במסך. הקוד לא נשלח בהתראה או בשעון." : "Applies to a dangerous command, a sensitive step and screen control. The code is never sent in a notification or to a watch."}
      </p>
    </>
  );
}
