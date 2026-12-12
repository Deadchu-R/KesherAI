import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";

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
      <label className="check">
        <input type="checkbox" checked={on} onChange={(e) => void api("/api/settings", { method: "PUT", body: { blockHighRiskPhone: e.target.checked } }).then(() => setOn(e.target.checked), () => undefined)} />
        {L("לחסום אישור של פעולות מסוכנות מהטלפון", "Block approving high-risk steps from the phone")}
      </label>
      <p className="muted small" dir="auto" style={{ overflowWrap: "anywhere" }}>
        {L("כשמופעל, בטלפון אפשר רק לדחות פעולה מסוכנת; מאשרים אותה במחשב.", "When on, the phone can only deny a high-risk step; approve it on the computer.")}
      </p>
    </>
  );
}
