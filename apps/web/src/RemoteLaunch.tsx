import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface RemoteAccess {
  enabled: boolean;
  tailscaleUrl?: string;
  token?: string;
}

type LaunchState =
  | { state: "checking" | "disabled" | "unreachable" }
  | { state: "ready"; href: string; qr?: string };

/**
 * Renders Tailscale launch status and address for the phone.
 * @param props.view - Current setup status and optional launch QR.
 * @param props.onRefresh - Refreshes the local setup status.
 */
export function RemoteLaunchCard({ view, onRefresh }: { view: LaunchState; onRefresh?: () => void }) {
  return (
    <section className="card stack" data-remote-launch style={{ minWidth: 0, overflowWrap: "anywhere" }}>
      <strong>{L("פתיחה בטלפון דרך Tailscale", "Open on your phone via Tailscale")}</strong>
      <p className="small" role="status">
        {view.state === "checking" && L("בודק את הגדרות החיבור…", "Checking connection settings…")}
        {view.state === "disabled" && L("גישה מרחוק כבויה. הפעילו גישה מרחוק ושליטה מהטלפון בהגדרות.", "Remote access is disabled. Enable remote access and control from the phone in Settings.")}
        {view.state === "unreachable" && L("אין כתובת HTTPS זמינה. בדקו ש-Tailscale מחובר במחשב וש-HTTPS מופעל בהגדרות הטלפון.", "No Tailscale HTTPS address is available. Check that Tailscale is connected on this computer and HTTPS is enabled in Phone settings.")}
        {view.state === "ready" && L("הקישור מוכן. התחברו ל-Tailscale בטלפון וסרקו את הקוד או פתחו את הקישור.", "The link is ready. Connect to Tailscale on your phone, then scan the QR code or open the link.")}
      </p>
      {view.state === "ready" && (
        <>
          {view.qr && <img src={view.qr} alt={L("קוד QR לפתיחת השליטה בטלפון", "QR code to open remote control on your phone")} width={180} height={180} style={{ maxWidth: "100%", height: "auto", alignSelf: "start" }} />}
          <a href={view.href} target="_blank" rel="noreferrer" style={{ alignSelf: "start" }}>{L("פתיחת שליטה מרחוק", "Open remote control")}</a>
        </>
      )}
      <p className="muted small">
        {L("אם החיבור נכשל, ודאו ששני המכשירים מחוברים לאותה רשת Tailscale. אם כתובת השירות הוגדרה ליציאה 7443, בדקו ש-TCP 7443 מותר ברשת הפרטית. Tailscale משתמש ב-UDP לחיבור ישיר ועשוי לעבור לממסר כש-UDP חסום.", "If the connection fails, check that both devices are on the same Tailnet. If the service is configured for port 7443, check that TCP 7443 is allowed on the private network. Tailscale uses UDP for direct connections and may fall back to a relay when UDP is blocked.")}
      </p>
      {onRefresh && <button type="button" onClick={onRefresh} disabled={view.state === "checking"} style={{ alignSelf: "start" }}>{L("בדיקה מחדש", "Check again")}</button>}
    </section>
  );
}

/**
 * Loads the local phone launch details when remote control is enabled.
 * @param props.enabled - Whether phone control is enabled on this computer.
 */
export function RemoteLaunch({ enabled }: { enabled: boolean }) {
  return enabled ? <ConfiguredLaunch /> : <RemoteLaunchCard view={{ state: "disabled" }} />;
}

function ConfiguredLaunch() {
  const [view, setView] = useState<LaunchState>({ state: "checking" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const remote = await api<RemoteAccess>("/api/remote", { signal });
        if (signal.aborted) return;
        if (!remote.enabled) {
          setView({ state: "disabled" });
          return;
        }
        const url = remote.tailscaleUrl ? new URL(remote.tailscaleUrl) : undefined;
        if (url?.protocol !== "https:" || !remote.token) {
          setView({ state: "unreachable" });
          return;
        }
        url.searchParams.set("token", remote.token);
        url.hash = "/remote";
        const href = url.href;
        setView({ state: "ready", href });
        const qr = await import("qrcode").then(({ default: qrCode }) => qrCode.toDataURL(href, { width: 360 })).catch(() => undefined);
        if (!signal.aborted && qr) setView({ state: "ready", href, qr });
      } catch {
        if (!signal.aborted) setView({ state: "unreachable" });
      }
    })();
    return () => controller.abort();
  }, [attempt]);
  return <RemoteLaunchCard view={view} onRefresh={() => {
    setView({ state: "checking" });
    setAttempt((n) => n + 1);
  }} />;
}
