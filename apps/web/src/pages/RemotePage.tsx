import { NativeCaptureSection } from "../NativeCaptureSection";
import { useEffect, useRef, useState } from "react";
import { api, isRemote } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { RemoteViewer } from "../RemoteViewer";
import { RemoteLaunch } from "../RemoteLaunch";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface Status { enabled: boolean; hasPin: boolean; google?: boolean; active: boolean; since?: string; device?: string; locked: boolean; waiting?: Array<{ code: string; device: string; at: string }>; trusted?: Array<{ id: string; name: string; at: string }> }

/** This phone's own random id (asked for "Always"; kept on the phone). */
function deviceId(): string {
  try {
    let id = localStorage.getItem("kesher.remoteDeviceId");
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem("kesher.remoteDeviceId", id);
    }
    return id;
  } catch {
    return crypto.randomUUID();
  }
}


/** What Google's device sign-in shows: the code to type and where. */
interface GoogleFlow { userCode: string; url: string; expiresAt: string }

/**
 * Google's device sign-in (type a short code at google.com/device; nothing needs to come back to this computer's
 * address, so it works from the phone over remote): start, then ask every few seconds until Google confirms.
 *
 * @param path - The route (`google/link` on the computer, `google/signin` on the phone).
 * @param extra - Sent with every call (the phone's id).
 * @param onDone - Called with the route's final answer once Google confirmed.
 */
function GoogleSignIn({ path, extra, label, onDone }: { path: string; extra?: Record<string, unknown>; label: string; onDone: (r: Record<string, unknown>) => void }) {
  const [flow, setFlow] = useState<GoogleFlow | null>(null);
  const [busy, setBusy] = useState(false);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  useEffect(() => {
    if (!flow) return;
    let live = true;
    const tick = async () => {
      while (live && Date.now() < new Date(flow.expiresAt).getTime()) {
        await new Promise((r) => setTimeout(r, 5000));
        if (!live) return;
        try {
          const r = await api<Record<string, unknown>>(path, { method: "POST", body: { op: "check", ...extra } });
          if (r.waiting === false) {
            setFlow(null);
            return doneRef.current(r);
          }
        } catch (e) {
          setFlow(null);
          return toast((e as Error).message);
        }
      }
      if (live) setFlow(null);
    };
    void tick();
    return () => {
      live = false;
    };
  }, [flow]);
  const start = () => {
    setBusy(true);
    void api<GoogleFlow>(path, { method: "POST", body: { op: "start", ...extra } }).then(setFlow, (e: Error) => toast(e.message)).finally(() => setBusy(false));
  };
  return flow ? (
    <div className="card stack" role="status">
      <span>{L("ב-Google: פתחו את הכתובת והקלידו את הקוד.", "At Google: open the address and type the code.")}</span>
      <a href={flow.url} target="_blank" rel="noreferrer" dir="ltr">{flow.url}</a>
      <strong dir="ltr" className="remote-google-code">{flow.userCode}</strong>
      <span className="muted small">{L("מחכה לאישור מ-Google…", "Waiting for Google…")}</span>
    </div>
  ) : (
    <button type="button" className="primary" disabled={busy} onClick={start}>{label}</button>
  );
}

/** The owner's answer to a phone asking for control. */
export function decideRemote(code: string, d: "once" | "always" | "deny"): Promise<unknown> {
  return api(`/api/remote-desktop/decide/${code}?d=${d}`, { method: "POST" });
}
/**
 * "Control the computer" (like Chrome Remote Desktop). On the computer: switch it on and set a PIN. On the phone:
 * the PIN, then the screen as pictures; tap = click, double tap = double click, long press = right click; keys,
 * text and scrolling below.
 */
export function RemotePage() {
  return isRemote() ? <RemoteControl /> : <RemoteSetup />;
}

/**
 * Monitors off or none attached (docs/REMOTE_CAPTURE.md): what KesherAI does by itself, and the opt-in ways that need
 * the owner (an HDMI dummy plug, a virtual display driver). KesherAI never installs a driver.
 */
function MonitorsOffHelp() {
  return (
    <details className="remote-help">
      <summary>{L("המסכים כבויים או שאין מסך מחובר?", "Monitors off, or none connected?")}</summary>
      <p className="muted small">{L("בזמן שהטלפון צופה, KesherAI לא נותן למסכים להירדם. אם הם כבר ישנים, בטלפון יש כפתור ״להעיר את המסך״. מחשב נעול אי אפשר לצלם: צריך לפתוח אותו קודם.", "While the phone watches, KesherAI keeps the monitors from sleeping. If they are already asleep, the phone has a “Wake the screen” button. A locked PC cannot be captured: unlock it first.")}</p>
      <p className="muted small">{L("מסך שכבה בכפתור או נותק נעלם מהמערכת, ואז אין מה לצלם. שתי דרכים, לבחירתכם: תקע HDMI או DisplayPort דמה (הכי בטוח, בלי תוכנה), או דרייבר מסך וירטואלי (Windows: מבוסס IddCx). KesherAI לא מתקין דרייברים בעצמו.", "A monitor switched off at its button or unplugged leaves the system, and then there is nothing to capture. Two ways, your choice: an HDMI or DisplayPort dummy plug (safest, no software), or a virtual display driver (Windows: IddCx-based). KesherAI never installs drivers by itself.")}</p>
    </details>
  );
}

/** On the computer: on/off and the PIN. */
function RemoteSetup() {
  const [st, setSt] = useState<Status | null>(null);
  const [pin, setPin] = useState("");
  const load = () => void api<Status>("/api/remote-desktop").then(setSt, () => undefined);
  useEffect(load, []);
  const save = (body: { enabled?: boolean; pin?: string }) =>
    void api<Status>("/api/remote-desktop/settings", { method: "PUT", body }).then((x) => { setSt(x); setPin(""); toast(L("נשמר.", "Saved.")); }, (e: Error) => toast(e.message));
  if (!st) return null;
  return (
    <div className="page stack">
      <h1>{L("שליטה במחשב מהטלפון", "Control this computer from the phone")}</h1>
      <p className="muted">{L("כמו Google Remote Desktop: מהטלפון (אפליקציית KesherAI, מחוברת למחשב הזה) רואים את המסך ולוחצים, מקלידים וגוללים. צריך את הקוד שקובעים כאן. כבוי כברירת מחדל.", "Like Google Remote Desktop: from the phone (the KesherAI app, paired with this computer) see the screen and tap, type and scroll. It needs the PIN set here. Off by default.")}</p>
      <section className="card stack">
        {st.google ? (
          <p className="row wrap">
            <span className="grow">{L("✓ חשבון Google מקושר: כדי לשלוט צריך להתחבר איתו וגם להקליד את הקוד.", "✓ A Google account is linked: control needs a sign-in with it AND the PIN.")}</span>
            <button type="button" onClick={() => void api("/api/remote-desktop/google/link", { method: "DELETE" }).then(load, (e: Error) => toast(e.message))}>{L("נתק את חשבון Google", "Unlink the Google account")}</button>
          </p>
        ) : (
          <div className="stack" role="note">
            <p className="warn-note">{L("מומלץ לקשר חשבון Google: בלי זה מספיק קוד (או אישור כאן) כדי לשלוט במחשב.", "Linking a Google account is recommended: without it a PIN (or an approval here) is enough to control this computer.")}</p>
            <GoogleSignIn path="/api/remote-desktop/google/link" label={L("קשר את חשבון Google שלי", "Link my Google account")} onDone={() => { toast(L("חשבון Google קושר.", "Google account linked.")); load(); }} />
          </div>
        )}
        <label className="stack small">
          {st.hasPin ? L("קוד חדש (6–12 ספרות)", "A new PIN (6-12 digits)") : L("קוד (6–12 ספרות)", "PIN (6-12 digits)")}
          <input type="password" inputMode="numeric" autoComplete="new-password" dir="ltr" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 12))} />
        </label>
        <button type="button" style={{ alignSelf: "start" }} disabled={pin.length < 6} onClick={() => save({ pin })}>{L("שמור קוד", "Save the PIN")}</button>
        <label className="check">
          <input type="checkbox" checked={st.enabled} onChange={(e) => save({ enabled: e.target.checked })} />
          {L("לאפשר שליטה מהטלפון", "Allow control from the phone")}
        </label>
        {st.active && (
          <p className="row">
            <span className="grow">{L(`📱 הטלפון שולט עכשיו (מ-${new Date(st.since!).toLocaleTimeString()})`, `📱 The phone is in control now (since ${new Date(st.since!).toLocaleTimeString()})`)}</span>
            <button type="button" className="danger" onClick={() => void api<Status>("/api/remote-desktop/end", { method: "POST" }).then(setSt)}>{L("נתק", "Disconnect")}</button>
          </p>
        )}
        {(st.waiting ?? []).map((w) => (
          <div key={w.code} className="card row wrap">
            <span className="grow">{L(`📱 ${w.device} מבקש לשלוט במחשב`, `📱 ${w.device} asks to control the computer`)}</span>
            <button type="button" className="primary" onClick={() => void decideRemote(w.code, "once").then(load)}>{L("אשר פעם אחת", "Allow once")}</button>
            <button type="button" onClick={() => void decideRemote(w.code, "always").then(load)}>{L("תמיד", "Always")}</button>
            <button type="button" className="danger" onClick={() => void decideRemote(w.code, "deny").then(load)}>{L("דחה", "Deny")}</button>
          </div>
        ))}
        {(st.trusted ?? []).length > 0 && (
          <div className="stack small">
            <span>{L("טלפונים שאושרו תמיד (נכנסים בלי קוד ובלי לשאול):", "Phones allowed for good (no PIN, no asking):")}</span>
            {st.trusted!.map((t) => (
              <div key={t.id} className="row">
                <span className="grow">{t.name} · {new Date(t.at).toLocaleDateString()}</span>
                <button type="button" onClick={() => void api(`/api/remote-desktop/trusted/${t.id}`, { method: "DELETE" }).then(load)}>{L("הסר", "Remove")}</button>
              </div>
            ))}
          </div>
        )}
        <p className="muted small">{L("בלי קוד: הטלפון מבקש, ומאשרים כאן או בהתראה בטלפון שלכם (פעם אחת / תמיד / דחה). ", "Without a PIN: the phone asks, and you answer here or in the notification on your phone (once / always / deny). ")}{L("חמש טעויות בקוד נועלות ל-10 דקות. סשן נגמר אחרי 15 דקות בלי פעולה. כשהטלפון שולט, מופיע פס למעלה בחלון של KesherAI עם “נתק”.", "Five wrong PINs lock it for 10 minutes. A session ends after 15 idle minutes. While the phone is in control, a bar at the top of KesherAI's window has “Disconnect”.")}</p>
        <MonitorsOffHelp />
      </section>
      <RemoteLaunch enabled={st.enabled} />
      <NativeCaptureSection />
    </div>
  );
}

/** On the phone: the PIN, then the screen. */
function RemoteControl() {
  const [token, setToken] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem("kesher.remoteDesktop");
    } catch {
      return null;
    }
  });
  const [pin, setPin] = useState("");
  const [asking, setAsking] = useState(false);
  // With a Google account linked on the computer: first sign in with it (a ticket), then the PIN.
  const [needGoogle, setNeedGoogle] = useState(false);
  const [ticket, setTicket] = useState<string | null>(null);
  useEffect(() => {
    void api<Status>("/api/remote-desktop").then((st) => setNeedGoogle(!!st.google), () => undefined);
  }, []);
  const begin = (t: string) => {
    setToken(t);
    try {
      sessionStorage.setItem("kesher.remoteDesktop", t);
    } catch {
      // only this page
    }
  };
  // Without the PIN: ask, then wait for the owner's answer (or start at once on a phone allowed for good).
  const ask = async () => {
    setAsking(true);
    try {
      const me = deviceId();
      const r = await api<{ id: string; token?: string }>("/api/remote-desktop/request", { method: "POST", body: { device: navigator.userAgent.includes("Android") ? "Android phone" : "Phone", deviceId: me } });
      if (r.token) return begin(r.token);
      for (let i = 0; i < 150; i++) {
        await new Promise((res) => setTimeout(res, 2000));
        const p = await api<{ state: string; token?: string }>(`/api/remote-desktop/request/${r.id}?deviceId=${encodeURIComponent(me)}`);
        if (p.state === "approved" && p.token) return begin(p.token);
        if (p.state !== "waiting") return toast(p.state === "denied" ? L("בעל המחשב דחה.", "The owner said no.") : L("הבקשה פגה.", "The request ran out."));
      }
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setAsking(false);
    }
  };
  const stop = (msg?: string) => {
    setToken(null);
    try {
      sessionStorage.removeItem("kesher.remoteDesktop");
    } catch {
      // nothing kept
    }
    if (msg) toast(msg);
  };

  if (!token)
    return (
      <div className="page stack">
        <h1>{L("שליטה במחשב", "Control the computer")}</h1>
        <form className="card stack" onSubmit={(e) => { e.preventDefault(); void api<{ token: string }>("/api/remote-desktop/session", { method: "POST", body: { pin, deviceId: deviceId(), ...(ticket ? { ticket } : {}), device: navigator.userAgent.includes("Android") ? "Android" : "phone" } }).then((r) => { setToken(r.token); setPin(""); try { sessionStorage.setItem("kesher.remoteDesktop", r.token); } catch { /* only this page */ } }, (err: Error) => toast(err.message)); }}>
          {needGoogle && !ticket && (
            <div className="stack">
              <span>{L("במחשב הזה מקושר חשבון Google. קודם מתחברים איתו, ואז מקלידים את הקוד.", "A Google account is linked to this computer. Sign in with it first, then enter the PIN.")}</span>
              <GoogleSignIn path="/api/remote-desktop/google/signin" extra={{ deviceId: deviceId(), device: navigator.userAgent.includes("Android") ? "Android" : "phone" }} label={L("התחברות עם Google", "Sign in with Google")} onDone={(r) => setTicket(String(r.ticket ?? ""))} />
            </div>
          )}
          {needGoogle && ticket && <span className="muted small">{L("✓ החשבון אומת. עכשיו הקוד.", "✓ The account is verified. Now the PIN.")}</span>}
          <label className="stack small">
            {L("הקוד שנקבע במחשב", "The PIN set on the computer")}
            <input type="password" inputMode="numeric" autoComplete="off" dir="ltr" autoFocus value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 12))} />
          </label>
          <button type="submit" className="primary" disabled={pin.length < 6 || (needGoogle && !ticket)}>{L("התחבר", "Connect")}</button>
          {!needGoogle && <button type="button" disabled={asking} onClick={() => void ask()}>{asking ? L("מחכה לאישור של בעל המחשב…", "Waiting for the computer's owner…") : L("בלי קוד: לבקש אישור מבעל המחשב", "No PIN: ask the computer's owner")}</button>}
          <p className="muted small">{L("צריך להדליק את זה במחשב עצמו: בתפריט ← שליטה מרחוק (קוד ו״לאפשר שליטה מהטלפון״).", "Switch it on at the computer first: the menu → Remote control (a PIN and “Allow control from the phone”).")}</p>
        </form>
        <NativeCaptureSection />
      </div>
    );

  return <RemoteViewer token={token} onEnd={stop} />;
}
