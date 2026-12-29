import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface TvList { devices: Array<{ id: string; name: string; ip: string }>; pairing: { pin: string; qr: string; expiresAt: number } | null }

/** Settings → Kesher TV: pair a TV with a QR code and a 6-hex-digit PIN, or with its IP address by hand. */
export function TvSection() {
  const [tv, setTv] = useState<TvList | null>(null);
  const [qr, setQr] = useState("");
  const [ip, setIp] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const load = () => void api<TvList>("/api/tv").then(setTv, () => setTv(null));
  useEffect(load, []);
  useEffect(() => {
    if (tv?.pairing) void QRCode.toDataURL(tv.pairing.qr, { margin: 1, width: 168 }).then(setQr, () => setQr(""));
    else setQr("");
  }, [tv?.pairing?.qr]);
  if (!tv) return null;
  const run = async (f: () => Promise<unknown>) => {
    setError("");
    try {
      await f();
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Card as="section" variant="card" className="stack">
      <h2>Kesher TV</h2>
      <p className="muted small">{L(
        "חיבור טלוויזיה (Android TV / Google TV) עם אפליקציית Kesher TV: סורקים את ה-QR או מקלידים את קוד ה-PIN בן 6 התווים. אם אי אפשר לסרוק, מזינים את כתובת ה-IP של הטלוויזיה.",
        "Pair a TV (Android TV / Google TV) running Kesher TV: scan the QR code or type the 6-character PIN. If scanning is not possible, enter the TV's IP address.",
      )}</p>
      {tv.devices.map((d) => (
        <div className="row" key={d.id}>
          <span>{d.name} · {d.ip}</span>
          <Button type="button" onClick={() => void run(() => api(`/api/tv/${encodeURIComponent(d.id)}`, { method: "DELETE" }))}>{L("הסר", "Remove")}</Button>
        </div>
      ))}
      {tv.pairing ? (
        <>
          {qr && <img src={qr} width={168} height={168} alt="QR" />}
          <p>PIN: <strong dir="ltr">{tv.pairing.pin}</strong></p>
          <div className="row">
            <input dir="ltr" placeholder="192.168.1.20" value={ip} onChange={(e) => setIp(e.target.value)} aria-label={L("כתובת IP של הטלוויזיה", "TV IP address")} />
            <input dir="ltr" placeholder="A1B2C3" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value)} aria-label="PIN" />
            <Button variant="primary" type="button" onClick={() => void run(async () => {
              await api("/api/tv/pair/confirm", { method: "POST", body: { ip, pin } });
              setIp("");
              setPin("");
            })}>{L("חבר", "Pair")}</Button>
          </div>
        </>
      ) : (
        <div className="row"><Button variant="primary" type="button" onClick={() => void run(() => api("/api/tv/pair/start", { method: "POST" }))}>{L("חבר טלוויזיה", "Pair a TV")}</Button></div>
      )}
      {error && <p className="error">{error}</p>}
    </Card>
  );
}
