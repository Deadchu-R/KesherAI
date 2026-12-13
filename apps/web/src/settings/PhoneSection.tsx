import { SharesSection } from "./SharesSection";
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { api, isRemote } from "../api";
import { AnywhereMode, type TunnelInfo } from "../AnywhereMode";
import { desktop } from "../library";
import { getLocale, t } from "../i18n";
import { StartupToggle } from "./StartupToggle";
import { HttpsCard } from "./HttpsCard";
import { NumberMatchToggle } from "./NumberMatchToggle";
import { BlockHighRiskToggle } from "./BlockHighRiskToggle";
import { clipboardWrite } from "../clipboard";

/** The newest Android app, published by .github/workflows/android.yml. */
const APK_URL = "https://github.com/Deadchu-R/KesherAI/releases/download/android-latest/KesherAI-android.apk";

interface Remote {
  enabled: boolean; keepAwake: boolean; anywhere: boolean; token: string; port: number;
  /** The game origin's port (web builds play there, never on KesherAI's own port); 0 when it is not running. */
  gamePort?: number;
  tunnel: TunnelInfo & { message?: string };
  addresses: Array<{ address: string; tailscale: boolean; mac: string; broadcast: string }>;
  /** The tailnet-only HTTPS address (tailscale serve), the phone's backup path when the hub is down. */
  tailscaleUrl?: string;
  allowFunnel?: boolean;
}

/** Settings → Phone: pairing a phone (a QR per address with a deep link), the access-from-anywhere link, and the newest APK. */
export function PhoneSection() {
  const [remote, setRemote] = useState<Remote | null>(null);
  const [qr, setQr] = useState<Array<{ url: string; image: string; tailscale: boolean }>>([]);
  const [copied, setCopied] = useState("");
  const [restart, setRestart] = useState(false);
  const [apkQr, setApkQr] = useState("");
  const [note, setNote] = useState("");
  const [anyBusy, setAnyBusy] = useState(false);
  const [anyQr, setAnyQr] = useState("");
  const anywhereLink = remote?.tunnel.url ? `${remote.tunnel.url}/?token=${encodeURIComponent(remote.token)}` : "";
  useEffect(() => {
    if (!anywhereLink) return setAnyQr("");
    void QRCode.toDataURL(`kesherai://connect?server=${encodeURIComponent(anywhereLink)}`, { margin: 1, width: 220 }).then(setAnyQr);
  }, [anywhereLink]);
  const setAnywhere = async (on: boolean) => {
    if (!remote) return;
    setAnyBusy(true);
    setNote("");
    try {
      const tunnel = await api<Remote["tunnel"]>("/api/remote/anywhere", { method: "POST", body: { on } });
      setRemote({ ...remote, anywhere: on, tunnel });
    } catch (e) {
      setNote((e as Error).message);
      setRemote({ ...remote, anywhere: on, tunnel: { ...remote.tunnel, running: false } });
    } finally {
      setAnyBusy(false);
    }
  };
  // The Go tsnet sidecar: a one-time QR through a tailnet node (docs/guides/sidecar-tsnet.md).
  const [sidecar, setSidecar] = useState(false);
  const [pair, setPair] = useState<{ link: string; image: string; exp: number } | null>(null);
  const [pairBusy, setPairBusy] = useState(false);
  const makeSidecarPair = async () => {
    setPairBusy(true);
    setNote("");
    try {
      const p = await api<{ link: string; exp: number }>("/api/sidecar/pair", { method: "POST" });
      setPair({ ...p, image: await QRCode.toDataURL(p.link, { margin: 1, width: 220 }) });
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setPairBusy(false);
    }
  };
  useEffect(() => {
    // The sidecar is a separate program: the page offers it only when it is built, and only on this computer.
    if (isRemote()) return;
    api<{ available: boolean }>("/api/sidecar")
      .then((s) => setSidecar(s.available))
      .catch(() => setSidecar(false));
  }, []);
  useEffect(() => {
    // From the phone app: pairing, the internet link and the tokens are changed only on the computer (asking would only be refused).
    if (isRemote()) return;
    void QRCode.toDataURL(APK_URL, { margin: 1, width: 140 }).then(setApkQr);
    api<Remote>("/api/remote")
      .then(async (r) => {
        setRemote(r);
        if (!r.enabled) return;
        const sorted = [...r.addresses].sort((a, b) => Number(b.tailscale) - Number(a.tailscale));
        setQr(
          await Promise.all(
            sorted.map(async (a) => {
              // The link also carries the network card's address, so the Android app can wake this computer.
              const wake = a.tailscale || a.mac === "00:00:00:00:00:00" ? "" : `&wake=${a.mac}&bcast=${a.broadcast}`;
              const url = `http://${a.address}:${r.port}/?token=${encodeURIComponent(r.token)}${wake}`;
              // The code opens the KesherAI Android app and connects; the copied link works in any browser.
              // `ts`: the tailnet-only HTTPS address, which the app keeps as the backup path when the hub is down.
              const deep = `kesherai://connect?server=${encodeURIComponent(url)}${r.tailscaleUrl ? `&ts=${encodeURIComponent(r.tailscaleUrl)}` : ""}`;
              return { url, image: await QRCode.toDataURL(deep, { margin: 1, width: 220 }), tailscale: a.tailscale };
            }),
          ),
        );
      })
      .catch(() => setRemote(null)); // not available from a phone itself
  }, []);
  if (!remote)
    return isRemote() ? (
      <section className="card stack">
        <h2>{getLocale() === "he" ? "חיבור מכשירים וגישה מכל מקום" : "Pairing and access from anywhere"}</h2>
        <p className="muted">{getLocale() === "he" ? "חיבור מכשיר חדש, קישור \"גישה מכל מקום\" והטוקנים משתנים רק במחשב עצמו, כדי שמי שמחזיק טלפון גנוב לא יוכל לפתוח את המחשב לאחרים. התראות ושאר ההגדרות עובדות גם מכאן." : "Pairing a new device, the access-from-anywhere link and the tokens are changed only on the computer itself, so a stolen phone cannot open the computer to others. Notifications and the other settings work from here too."}</p>
      </section>
    ) : null;
  const setRemote2 = async (patch: { enabled?: boolean; keepAwake?: boolean }) => {
    const res = await api<{ firewall?: string }>("/api/settings", { method: "PUT", body: { remote: patch } });
    setRemote({ ...remote, ...patch });
    if (res.firewall === "declined") setNote(t("firewallDeclined"));
    if (patch.enabled !== undefined) {
      // The server only starts listening for other devices after a restart; the desktop app does it right away.
      if (desktop()?.restart) void desktop()!.restart!();
      else setRestart(true);
    }
  };
  return (
    <section className="card stack">
      <h2>{t("phone")}</h2>
      <p className="muted">{t("phoneHint")}</p>
      <label className="check">
        <input type="checkbox" checked={remote.enabled} onChange={(e) => void setRemote2({ enabled: e.target.checked })} />
        {t("remoteEnable")}
      </label>
      {restart && <p className="pill warn" style={{ alignSelf: "flex-start" }}>{t("restartToApply")}</p>}
      <label className="check">
        <input type="checkbox" checked={remote.keepAwake} disabled={!remote.enabled} onChange={(e) => void setRemote2({ keepAwake: e.target.checked })} />
        {t("keepAwake")}
      </label>
      <StartupToggle />
      <NumberMatchToggle />
      <BlockHighRiskToggle />
      <HttpsCard />
      {note && <p className="error">{note}</p>}
      <div className="card stack anywhere">
        <label className="check">
          <input type="checkbox" checked={remote.anywhere} disabled={anyBusy} onChange={(e) => void setAnywhere(e.target.checked)} />
          <strong>{t("anywhere")}</strong>
        </label>
        <p className="muted">{t("anywhereHint")}</p>
        <AnywhereMode tunnel={remote.tunnel} allowFunnel={!!remote.allowFunnel} onChange={(tunnel, allowFunnel) => setRemote({ ...remote, tunnel, ...(allowFunnel !== undefined ? { allowFunnel } : {}) })} />
        {anyBusy && <p className="muted">{remote.tunnel.installed ? t("anywhereConnecting") : t("anywhereDownloading")}</p>}
        {remote.anywhere && remote.tunnel.error && !anyBusy && <p className="error">{remote.tunnel.error}</p>}
        {anyQr && (
          <figure className="qr">
            <img src={anyQr} alt={t("scanToConnect")} width={220} height={220} />
            <figcaption className="mono muted" dir="ltr">{remote.tunnel.url}</figcaption>
            <button type="button" onClick={() => void clipboardWrite(anywhereLink).then(() => setCopied(anywhereLink), () => undefined)}>
              {copied === anywhereLink ? t("copied") : t("copyLink")}
            </button>
          </figure>
        )}
        {anyQr && <p className="muted small">{t("anywhereNote")}</p>}
        {remote.tunnel.url && (
          <p className="row">
            {/* A plain https link that opens the phone app and connects, from any messaging app (the key stays in the link's # part, which the browser never sends). */}
            <button type="button" onClick={() => {
              const link = `${remote.tunnel.url}/open#t=${encodeURIComponent(remote.token)}`;
              const text = getLocale() === "he" ? "לחיצה על הקישור בטלפון פותחת את KesherAI ומתחברת למחשב (לא לשתף עם אחרים)" : "Tap this on the phone to open KesherAI and connect (do not share it)";
              if (navigator.share) void navigator.share({ title: "KesherAI", text, url: link }).catch(() => undefined);
              else void clipboardWrite(link).then(() => setCopied(link), () => undefined);
            }}>📲 {copied.endsWith("/open#t=" + encodeURIComponent(remote.token)) ? t("copied") : getLocale() === "he" ? "קישור לטלפון (לשלוח לעצמי)" : "A link for the phone (send it to yourself)"}</button>
            <span className="muted small">{getLocale() === "he" ? "שולחים לעצמך בוואטסאפ או במייל, ולוחצים עליו בטלפון: האפליקציה נפתחת ומתחברת." : "Send it to yourself by WhatsApp or mail and tap it on the phone: the app opens and connects."}</span>
          </p>
        )}
      </div>
      {sidecar && (
        <div className="card stack anywhere">
          <strong>{t("sidecarQr")}</strong>
          <p className="muted small">{t("sidecarHint")}</p>
          <div className="row">
            <button type="button" onClick={() => void makeSidecarPair()} disabled={pairBusy}>
              {pair ? t("sidecarNew") : t("sidecarMake")}
            </button>
            {pair && <span className="muted small">{t("sidecarNote")}</span>}
          </div>
          {pair && (
            <figure className="qr">
              <img src={pair.image} alt={t("sidecarQr")} width={220} height={220} />
              <figcaption className="mono muted" dir="ltr">{new Date(pair.exp * 1000).toLocaleTimeString()}</figcaption>
              <button type="button" onClick={() => void clipboardWrite(pair.link).then(() => setCopied(pair.link), () => undefined)}>
                {copied === pair.link ? t("copied") : t("copyLink")}
              </button>
            </figure>
          )}
        </div>
      )}
      <p className="muted">{t("wakeHint")} <a href="https://github.com/Deadchu-R/KesherAI/blob/main/docs/WAKE_ON_LAN.md" target="_blank" rel="noreferrer">docs/WAKE_ON_LAN.md</a></p>
      <div className="row" style={{ alignItems: "flex-start" }}>
        {qr.map((q) => (
          <figure key={q.url} className="qr">
            <img src={q.image} alt={t("scanToConnect")} width={220} height={220} />
            <figcaption className="mono muted" dir="ltr">{q.url.split("/?")[0]}{q.tailscale ? " · Tailscale" : ""}</figcaption>
            <button type="button" onClick={() => void clipboardWrite(q.url).then(() => setCopied(q.url), () => undefined)}>
              {copied === q.url ? t("copied") : t("copyLink")}
            </button>
          </figure>
        ))}
      </div>
      {qr.length > 0 && <p className="muted">{t("phoneApp")}</p>}
      {qr.length > 0 && <p className="muted">{t("firewallHint")}</p>}
      {qr.length > 0 && !!remote.gamePort && <GamePortLine port={remote.gamePort} />}
      {qr.length > 0 && apkQr && (
        <figure className="qr">
          <img src={apkQr} alt={t("installApp")} width={140} height={140} />
          <figcaption className="muted">{t("installApp")}</figcaption>
          <a href={APK_URL} target="_blank" rel="noreferrer">{t("downloadApk")}</a>
        </figure>
      )}
      <SharesSection />
    </section>
  );
}

/**
 * The game origin's port (games from "Play on the phone" open on their own port, so a game cannot reach KesherAI's
 * API or the phone's key), with the one-time Windows Firewall rule for it.
 */
function GamePortLine({ port }: { port: number }) {
  const he = getLocale() === "he";
  const [note, setNote] = useState("");
  const allow = () =>
    void api<{ firewall: string }>("/api/games/web-origin/firewall", { method: "POST" }).then(
      (r) => setNote(r.firewall === "declined" ? (he ? "Windows לא אישר." : "Windows did not allow it.") : he ? "מוכן." : "Ready."),
      (e: Error) => setNote(e.message),
    );
  return (
    <p className="muted small row" style={{ flexWrap: "wrap", gap: 6 }}>
      <span>{he ? "משחקי ווב נפתחים בפורט נפרד" : "Web games open on their own port"}: <bdi className="mono">{port}</bdi></span>
      {!isRemote() && <button type="button" onClick={allow}>{he ? "אפשר משחקים בחומת האש" : "Allow games through the firewall"}</button>}
      {note && <span role="status">{note}</span>}
    </p>
  );
}
