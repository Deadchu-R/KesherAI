import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const when = (ms: number) => new Date(ms).toLocaleString(getLocale() === "he" ? "he-IL" : undefined, { dateStyle: "short", timeStyle: "short" });

interface Watch { id: string; name: string; createdAt: number; lastUsed: number }
interface Pairing { code: string; expiresAt: number; qr: string }

/**
 * Settings → Phone → Watches: pair a watch with a one-time code (digits and a QR code), see the paired watches, and
 * "Revoke watch" (one or all; the key stops working at once). A watch key opens only the waiting approvals and Approve /
 * Deny of low-risk ones (packages/core/src/watch-tokens.ts).
 */
export function WatchPairingSection() {
  const [watches, setWatches] = useState<Watch[] | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [qr, setQr] = useState("");
  const load = () => void api<{ watches?: Watch[] }>("/api/watch/devices").then((r) => setWatches(Array.isArray(r?.watches) ? r.watches : []), () => setWatches([]));
  useEffect(load, []);
  useEffect(() => {
    if (!pairing) {
      setQr("");
      return;
    }
    void QRCode.toDataURL(pairing.qr, { margin: 1, width: 168 }).then(setQr, () => setQr(""));
    // The code ends by itself; the list then shows the new watch (if one paired).
    const t = setTimeout(() => {
      setPairing(null);
      load();
    }, Math.max(0, pairing.expiresAt - Date.now()));
    return () => clearTimeout(t);
  }, [pairing]);
  const start = () => void api<Pairing>("/api/watch/pair", { method: "POST" }).then(setPairing, (e: Error) => toast(e.message));
  const stop = () => {
    setPairing(null);
    void api("/api/watch/pair", { method: "DELETE" }).then(load, () => load());
  };
  const revoke = (w: Watch) => confirm(L(`לבטל את ${w.name}? המפתח של השעון יפסיק לעבוד מיד.`, `Revoke ${w.name}? The watch's key stops working at once.`)) && void api(`/api/watch/devices/${encodeURIComponent(w.id)}`, { method: "DELETE" }).then(load, (e: Error) => toast(e.message));
  const revokeAll = () => confirm(L("לבטל את כל השעונים? כל אחד יצטרך להתחבר מחדש.", "Revoke every watch? Each must pair again.")) && void api("/api/watch/devices", { method: "DELETE" }).then(load, (e: Error) => toast(e.message));
  if (!watches) return null;
  return (
    <Card as="section" variant="card" className="stack">
      <h2>{L("שעונים", "Watches")}</h2>
      <p className="muted small">{L("שעון שמתחבר מקבל מפתח משלו שפותח רק את האישורים הממתינים: אישור או דחייה של פעולות בסיכון נמוך, ודחייה בלבד של פעולות בסיכון גבוה. המפתח נשמר במחשב מוצפן בהגנה של המערכת, ומפסיק לעבוד אחרי 30 ימים בלי שימוש.", "A watch that pairs gets a key of its own that opens only the waiting approvals: Approve or Deny on low-risk ones, Deny only on high-risk ones. The computer keeps it sealed with the system's own protection, and it stops working after 30 days unused.")}</p>
      {pairing ? (
        <div className="stack">
          <p>{L("סרקו את הקוד בשעון, או הקלידו את המספר. הקוד עובד פעם אחת עד", "Scan the code on the watch, or type the number. It works once, until")} {when(pairing.expiresAt)}.</p>
          <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
            {qr ? <img src={qr} width={168} height={168} alt={L("קוד QR לחיבור שעון", "QR code to pair a watch")} /> : null}
            <b dir="ltr" style={{ fontSize: 28, letterSpacing: 4 }}>{pairing.code.slice(0, 4)} {pairing.code.slice(4)}</b>
          </div>
          <div className="row">
            <Button onClick={stop}>{L("סגור", "Close")}</Button>
            <Button onClick={load}>{L("רענן", "Refresh")}</Button>
          </div>
        </div>
      ) : (
        <div className="row">
          <Button variant="primary" onClick={start}>{L("חבר שעון", "Pair a watch")}</Button>
        </div>
      )}
      {watches.length ? (
        <ul className="al-list">
          {watches.map((w) => (
            <li key={w.id} className="row" style={{ flexWrap: "wrap" }}>
              <span className="grow"><b>{w.name}</b> <span className="muted">· {L("חובר", "paired")} {when(w.createdAt)} · {L("שימוש אחרון", "last used")} {when(w.lastUsed)}</span></span>
              <Button className="danger" onClick={() => revoke(w)}>{L("בטל שעון", "Revoke watch")}</Button>
            </li>
          ))}
        </ul>
      ) : <p className="muted">{L("אין שעונים מחוברים.", "No watches paired.")}</p>}
      {watches.length > 1 ? (
        <div className="row">
          <Button className="danger" onClick={revokeAll}>{L("בטל את כל השעונים", "Revoke every watch")}</Button>
        </div>
      ) : null}
    </Card>
  );
}
