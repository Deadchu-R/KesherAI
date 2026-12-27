/** What the phone's settings panel shows (PhoneSettings.tsx has the button; this loads when it opens). */
import { appHome, deviceKey, disconnectComputer } from "./api";
import { phoneNotify, setPhoneNotify, type PhoneNotifyState } from "./phoneNotify";
import { getLocale, switchLocale, t, he$ } from "./i18n";
import { PhoneAppUpdates } from "./pages/PhoneUpdates";
import { useEffect, useState } from "react";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * This phone's notifications: always says where things stand, and has the switch. Turning it on makes Android
 * ask for its permission (when it has not been given); turning it off stops the connection. When something is
 * missing (an old app, no key for this phone) it says what, instead of showing nothing.
 *
 * @param props.inApp - Whether the page runs inside the Android app.
 */
function PhoneNotifications({ inApp }: { inApp: boolean }) {
  const plugin = phoneNotify();
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: Record<string, unknown> } }).Capacitor;
  const [s, setS] = useState<PhoneNotifyState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!plugin) return;
    const load = () => void plugin.status().then(setS, (e: Error) => setError(e?.message || String(e)));
    load();
    const t = window.setInterval(() => !document.hidden && load(), 4000);
    return () => window.clearInterval(t);
  }, [plugin]);

  if (!plugin) {
    const native = !!cap?.isNativePlatform?.();
    return (
      <>
        <p className="phone-set-line" dir="auto">
          {native || inApp
            ? L("האפליקציה בטלפון לא כוללת את רכיב ההתראות. עדכנו אותה: מסך הבית של האפליקציה ← \"בדוק עדכונים לאפליקציה\".", "The app on this phone has no notifications part. Update it: the app's home screen → \"Check for app updates\".")
            : L("התראות למכשיר הזה מגיעות דרך אפליקציית KesherAI לאנדרואיד. בדפדפן אין התראות.", "Notifications for this device come through the KesherAI Android app. A browser gets none.")}
        </p>
        <p className="muted small" dir="ltr">app: {String(inApp)} · native: {String(native)} · plugins: {cap?.Plugins ? Object.keys(cap.Plugins).join(", ") || "none" : "no bridge"}</p>
      </>
    );
  }
  const on = !!s?.live && !!s?.permission;
  const set = async (want: boolean) => {
    setBusy(true);
    setError("");
    try {
      let now = s ?? (await plugin.status());
      // Android's own question first (it needs no computer).
      if (want && !now.permission && plugin.askPermission) now = await plugin.askPermission();
      if (deviceKey()) now = await setPhoneNotify(want, want ? now.push : false);
      else if (plugin.setLive) now = await plugin.setLive({ live: want });
      else throw new Error(L("לטלפון הזה אין מפתח משלו. חברו אותו שוב: במחשב, הגדרות ← טלפון.", "This phone has no key of its own. Pair it again: on the computer, Settings → Phone."));
      setS(now);
      // Android stops asking after two refusals: its own settings are the way then.
      if (want && !now.permission) void plugin.openSettings();
    } catch (e) {
      setError((e as Error).message || String(e));
    } finally {
      setBusy(false);
    }
  };
  const state = !s ? L("בודק…", "Checking…")
    : !s.permission ? L("אנדרואיד עוד לא מרשה ל-KesherAI להציג התראות.", "Android does not let KesherAI show notifications yet.")
    : !s.live ? L("כבויות.", "Off.")
    : s.connected ? L("🟢 פעילות: מחובר למחשב.", "🟢 On: connected to the computer.")
    : L("פעילות: מתחבר למחשב…", "On: connecting to the computer…");
  return (
    <>
      <p className="phone-set-line" dir="auto">{state}</p>
      <label className="check phone-set-switch">
        <input type="checkbox" checked={on} disabled={busy} onChange={(e) => void set(e.target.checked)} />
        <span>{L("קבל התראות מהמחשב בטלפון הזה", "Get the computer's notifications on this phone")}</span>
      </label>
      {s && !s.permission && <Button variant="primary" type="button" disabled={busy} onClick={() => void set(true)}>{L("אשר התראות", "Allow notifications")}</Button>}
      <Button type="button" onClick={() => void plugin.openSettings()}>🔔 {L("הגדרות ההתראות באנדרואיד (סוגים, צליל)", "Android notification settings (kinds, sound)")}</Button>
      {plugin.hideFixed && s?.live && <Button type="button" onClick={() => void plugin.hideFixed!().catch((e: Error) => setError(e.message))}>🙈 {L("הסתר את ההתראה הקבועה \"מחובר\"", "Hide the fixed \"connected\" notification")}</Button>}
      {plugin.hideFixed && s?.live && <p className="muted small" dir="auto">{L("נפתח מסך של אנדרואיד: כבו שם את המתג. ההתראות עצמן ממשיכות להגיע.", "An Android screen opens: turn the switch off there. The notifications themselves keep arriving.")}</p>}
      {!deviceKey() && <p className="muted small" dir="auto">{L("לטלפון הזה אין מפתח משלו, ולכן החיבור הישיר למחשב לא יעבוד עד שתחברו אותו שוב (במחשב: הגדרות ← טלפון).", "This phone has no key of its own, so the direct connection will not work until you pair it again (on the computer: Settings → Phone).")}</p>}
      {error && <p className="error" dir="auto">{error}</p>}
    </>
  );
}

/**
 * @param props.close - Closes the panel.
 * @param props.host - The connected computer's name, when known.
 * @param props.onLocale - Called after the language changes.
 */
export function PhoneSettingsPanel({ close, host, onLocale }: { close: () => void; host: string; onLocale: () => void }) {
  const home = appHome()?.replace(/\/$/, "");
  const go = (path: string) => () => (location.href = `${home}${path}`);
  return (
    <>
      <div className="row inbox-pop-head">
        <strong className="grow">{L("הגדרות הטלפון", "Phone settings")}</strong>
        <button type="button" className="icon-btn" aria-label={L("סגור", "Close")} onClick={close}>✕</button>
      </div>
      <p className="muted small phone-set-note">{L("מה שכאן שייך למכשיר הזה בלבד. הגדרות המחשב נמצאות ב\"הגדרות המחשב\".", "What is here belongs to this device only. The computer's settings are under \"PC settings\".")}</p>
      <p className="phone-set-line" dir="auto">🟢 {L("מחובר אל", "Connected to")} <strong>{host || location.hostname}</strong> <span className="muted small" dir="ltr">{location.host}</span></p>
      {/* Two kinds of settings, kept apart: this phone's (here) and the computer's (one tap away, named). */}
      <div className="phone-set-group">
        <a className="button" href="#/settings" onClick={close}>🖥 {L("הגדרות המחשב (PC settings)", "PC settings (the computer's)")}</a>
        <a className="button" href="#/health" onClick={close}>❤ {L("בריאות המחשב והטלפון", "PC and phone health")}</a>
        <a className="button" href="#/logs" onClick={close}>📜 {L("יומנים (לוגים) של המחשב", "The computer's logs")}</a>
      </div>
      <div className="phone-set-group">
        <div className="side-edit-title">{L("התראות", "Notifications")}</div>
        <PhoneNotifications inApp={!!home} />
      </div>
      {home && (
        <div className="phone-set-group">
          <div className="side-edit-title">{L("עדכוני האפליקציה", "App updates")}</div>
          {/* Checked and installed here: the connection to the computer stays. */}
          <PhoneAppUpdates />
        </div>
      )}
      <div className="phone-set-group">
        <div className="side-edit-title">{L("תצוגה", "Display")}</div>
        <button type="button" onClick={() => { void switchLocale(getLocale() === "he" ? "en" : "he").then(onLocale); }}>🌐 {getLocale() === "he" ? "English" : "עברית"}</button>
        <a className="button" href="#/settings/appearance" onClick={close}>🎨 {L("מראה (משותף עם המחשב)", "Appearance (shared with the computer)")}</a>
      </div>
      {/* Nothing above leaves the computer. What does is folded here and says so. */}
      <details className="phone-set-leave">
        <summary>{L("יציאה מהמחשב הזה", "Leaving this computer")}</summary>
        <div className="phone-set-group">
          <p className="muted small phone-set-line">{L("הכפתורים האלה סוגרים את המסך של המחשב. העבודה במחשב ממשיכה, וחוזרים אליו מרשימת המחשבים.", "These close the computer's screen. Work on the computer goes on, and you come back from the list of computers.")}</p>
          {home && <button type="button" onClick={go("/?switch=1")}>⇄ {t("switchComputer")}</button>}
          {home && <button type="button" onClick={go("/local.html?chat=1")}>📱 {t("phoneChat")}</button>}
          <button type="button" className="danger" onClick={() => confirm(t("disconnectSure")) && disconnectComputer()}>⏏ {t("disconnectComputer")}</button>
        </div>
      </details>
    </>
  );
}
