import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { Switch } from "../ui/Switch";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * Settings → Phone: block approving high-risk steps from the phone (off by default). When on, a HIGH-risk approval
 * card on the phone shows Deny only and the server refuses a remote Approve. Only this computer can change it.
 */
export function BlockHighRiskToggle() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    void api<{ blockHighRiskPhone?: boolean }>("/api/settings").then((s) => setOn(s.blockHighRiskPhone === true), () => undefined);
  }, []);
  if (on === null) return null;
  return (
    <>
      <Switch checked={on} onChange={(on) => void api("/api/settings", { method: "PUT", body: { blockHighRiskPhone: on } }).then(() => setOn(on), () => undefined)} label={L("לחסום אישור של פעולות מסוכנות מהטלפון", "Block approving high-risk steps from the phone")} />
      <p className="muted small" dir="auto" style={{ overflowWrap: "anywhere" }}>
        {L("כשמופעל, בטלפון אפשר רק לדחות פעולה מסוכנת; מאשרים אותה במחשב.", "When on, the phone can only deny a high-risk step; approve it on the computer.")}
      </p>
    </>
  );
}
