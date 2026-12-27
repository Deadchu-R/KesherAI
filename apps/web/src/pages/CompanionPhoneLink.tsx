import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What the Companion says about its hub link (packages/companion/src/remote.ts `RemoteStatus`). */
interface RemoteStatus {
  linked: boolean;
  pairing?: { code: string; fingerprint: string; expiresAt: number };
  url?: string;
  lastPollAt?: number;
  error?: string;
}

/**
 * "Control from the phone while KesherAI is off": pairs the Companion with the owner's hub (the same code and
 * fingerprint check as pairing the PC), so the phone can start, repair or update KesherAI even when it is closed.
 * Calls go through KesherAI's relay (`/api/companion/remote`); the buttons for the phone itself are on the hub page.
 */
export function CompanionPhoneLink() {
  const [s, setS] = useState<RemoteStatus>();
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => void api<RemoteStatus>("/api/companion/remote").then(setS).catch(() => undefined), []);
  useEffect(() => {
    load();
    // While a code waits for approval the state is read every 4 seconds; otherwise once a minute.
    const t = setInterval(load, s?.pairing ? 4000 : 60_000);
    return () => clearInterval(t);
  }, [load, s?.pairing]);

  async function call(action: "pair" | "unlink") {
    setBusy(true);
    try {
      setS(await api<RemoteStatus>("/api/companion/remote", { method: "POST", body: { action } }));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!s) return null;
  return (
    <Card as="section" variant="card" className="stack companion-phone" aria-label={L("שליטה מהטלפון", "Control from the phone")}>
      <strong>{L("שליטה מהטלפון כש-KesherAI כבוי", "Control from the phone while KesherAI is off")}</strong>
      <p className="muted small">{L("ה-Companion מתחבר ל-Hub (בקשה יוצאת בלבד, בלי פורט פתוח). מהטלפון אפשר להפעיל, לתקן ולעדכן את KesherAI. הפקודות מוצפנות, תקפות כמה דקות ורצות פעם אחת.", "The Companion connects to the hub (outgoing requests only, no open port). From the phone you can start, repair and update KesherAI. Commands are sealed, valid a few minutes and run once.")}</p>
      {s.linked && (
        <p className="small" role="status">
          {L("מחובר ל-Hub", "Linked to the hub")}
          {s.lastPollAt ? ` · ${L("בדיקה אחרונה", "last check")} ${new Date(s.lastPollAt).toLocaleTimeString()}` : ""}
          {s.error ? ` · ${s.error}` : ""}
        </p>
      )}
      {s.pairing && (
        <div className="stack small" role="status">
          <span>{L("בדף ה-Hub (מחוברים כבעלים) הזינו את הקוד ובדקו שטביעת האצבע זהה:", "On the hub page (signed in as the owner) enter this code and check the fingerprint matches:")}</span>
          <strong dir="ltr" style={{ fontSize: "var(--fs-6)", letterSpacing: 2 }}>{s.pairing.code}</strong>
          <span dir="ltr">{L("טביעת אצבע", "Fingerprint")} {s.pairing.fingerprint}</span>
        </div>
      )}
      <div className="row" style={{ gap: "var(--sp-2)", flexWrap: "wrap" }}>
        {!s.linked && !s.pairing && <button className="primary" disabled={busy} onClick={() => void call("pair")}>{L("חבר לטלפון", "Connect to the phone")}</button>}
        {s.linked && <Button disabled={busy} onClick={() => void call("unlink")}>{L("נתק", "Disconnect")}</Button>}
      </div>
    </Card>
  );
}
