import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { startPolling } from "./poll";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface View { waiting: Array<{ origin: string; url: string }>; approved: string[] }

/** Home-network addresses saved in the library or in page routines: allow one, or take it back. Hidden when none. */
export function HomeNetPanel() {
  const [view, setView] = useState<View | null>(null);
  const load = useCallback(() => api<View>("/api/home-net").then(setView, () => undefined), []);
  useEffect(() => {
    return startPolling(load, 5000, { whenHidden: "pause" });
  }, [load]);
  const act = (what: "approve" | "remove", origin: string) => void api<View>(`/api/home-net/${what}`, { method: "POST", body: { origin } }).then(setView, (e: Error) => toast(e.message));
  if (!view || (!view.waiting.length && !view.approved.length)) return null;
  return (
    <Card as="section" variant="card">
      <strong>{L("כתובות ברשת הביתית", "Home-network addresses")}</strong>
      <p className="muted small">{L("כתובות ברשת הביתית או במחשב הזה חסומות. אישור תקף לכתובת הזו בלבד.", "Addresses on the home network or on this computer are blocked. Allowing covers that one address only.")}</p>
      {view.waiting.map((w) => (
        <div key={w.origin} className="row" style={{ flexWrap: "wrap" }}>
          <span className="grow" style={{ overflowWrap: "anywhere", minWidth: 0 }}><bdi dir="ltr">{w.origin}</bdi> <span className="muted small">{L("ממתינה לאישור", "waiting for approval")}</span></span>
          <Button variant="primary" onClick={() => act("approve", w.origin)}>{L("אישור הכתובת", "Allow this address")}</Button>
        </div>
      ))}
      {view.approved.map((origin) => (
        <div key={origin} className="row" style={{ flexWrap: "wrap" }}>
          <span className="grow" style={{ overflowWrap: "anywhere", minWidth: 0 }}><bdi dir="ltr">{origin}</bdi> <span className="muted small">{L("מאושרת", "allowed")}</span></span>
          <Button onClick={() => act("remove", origin)}>{L("הסרה", "Remove")}</Button>
        </div>
      ))}
    </Card>
  );
}
