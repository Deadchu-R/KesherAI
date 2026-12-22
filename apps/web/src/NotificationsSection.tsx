import { listOf } from "./safe-answer";
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { Select } from "./ui/Select";
import { PhoneAppNotifications } from "./PhoneAppNotifications";
import { PhoneCategories } from "./PhoneCategories";
import { ScheduleSetting } from "./settings/ScheduleSetting";
import { USE_TITLE } from "./schedule-view";
import { clipboardWrite } from "./clipboard";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
// The server's long 403 for these settings is in English ("Where notifications go … changed only
// on the computer itself."); on the phone, say it in the page's language. Other errors stay as they are.
const say = (e: Error) => (e.message.includes("changed only on the computer itself") ? L("הגדרה שזמינה רק במחשב עצמו.", "a setting only the computer itself may change.") : e.message);

interface Settings {
  ntfy: { enabled: boolean; server: string; topic?: string };
  desktop: boolean;
  minSeconds: number;
  includeText: boolean;
  waiting: boolean;
  agents?: boolean;
  approveButtons?: boolean;
  runDone?: boolean;
  runFailed?: boolean;
  runApproval?: boolean;
  waitingSeconds?: number;
  questionReminderMinutes?: number;
  subscribeUrl: string;
  recent: Array<{ title: string; at: number; channels: string[] }>;
}

/**
 * Notifications: on the phone through the free ntfy app, and on this
 * computer, when long work ends or an agent waits for the user.
 */
export function NotificationsSection() {
  const [s, setS] = useState<Settings | null>(null);
  const [qr, setQr] = useState("");
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    api<Settings>("/api/notifications").then(setS, (e: Error) => setError(say(e)));
  }, []);
  useEffect(() => {
    if (s?.subscribeUrl) void QRCode.toDataURL(s.subscribeUrl, { margin: 1, width: 168 }).then(setQr, () => setQr(""));
  }, [s?.subscribeUrl]);
  const put = async (body: Record<string, unknown>) => {
    setError("");
    try {
      setS(await api<Settings>("/api/notifications", { method: "PUT", body }));
    } catch (e) {
      setError(say(e as Error));
    }
  };
  const test = async () => {
    setMsg("");
    setError("");
    try {
      const r = await api<{ channels: string[] }>("/api/notifications/test", { method: "POST" });
      setMsg(
        r.channels.includes("app") ? L("הטלפון אישר שקיבל את התראת הבדיקה. התראות על עבודה שהסתיימה לא קופצות כשהאפליקציה פתוחה על המסך; \"מחכה לך\" קופצת תמיד.", "The phone confirmed it got the test. Notes about finished work do not pop up while the app is open on screen; \"waiting for you\" always does.")
        : r.channels.includes("phone") ? L("האפליקציה בטלפון לא ענתה, אז ההתראה נשלחה דרך ntfy.", "The phone app did not answer, so the test went through ntfy.")
        : L("לא נשלח לטלפון: האפליקציה בטלפון לא מחוברת כרגע, ו-ntfy כבוי. פתחו את האפליקציה בטלפון ונסו שוב.", "Nothing went to the phone: the phone app is not connected right now, and ntfy is off. Open the app on the phone and try again."),
      );
    } catch (e) {
      setError(say(e as Error));
    }
  };
  if (!s) return error ? <section className="card stack"><h2>{L("התראות", "Notifications")}</h2><p className="muted">{error}</p></section> : null;
  return (
    <>
    <PhoneAppNotifications />
    <PhoneApps />
    {/* What reaches the phone, per category (approved board "Phone notifications settings"). */}
    <section className="card"><PhoneCategories /></section>
    {/* Quiet hours: the same weekly schedule editor as the update hours; approvals always reach the phone. */}
    <section className="card stack">
      <h2 dir="auto" style={{ overflowWrap: "anywhere" }}>🌙 {L(...USE_TITLE.quiet)}</h2>
      <ScheduleSetting use="quiet" />
    </section>
    <section className="card stack">
      <h2>{L("התראות", "Notifications")}</h2>
      <p className="muted">{L("הודעה כשעבודה ארוכה מסתיימת (צ׳אט, סוכן או הורדה), או כשסוכן מחכה לאישור שלכם — גם כשאתם רחוקים מהמחשב.", "A message when long work ends (a chat, an agent or a download), or when an agent waits for your approval — even away from the computer.")}</p>
      <label className="check"><input type="checkbox" checked={s.desktop} onChange={(e) => void put({ desktop: e.target.checked })} /> {L("גם במחשב הזה, כשהחלון לא בחזית", "Also on this computer, when the window is not in front")}</label>
      <label className="check"><input type="checkbox" checked={s.waiting} onChange={(e) => void put({ waiting: e.target.checked })} /> {L("כשסוכן מחכה לאישור או לתשובה", "When an agent waits for an approval or an answer")}</label>
      {s.waiting && (
        <>
          <label className="row small" style={{ gap: "var(--sp-2)", paddingInlineStart: 26 }}>
            {L("אחרי", "After")}
            <Select value={s.waitingSeconds ?? 60} onChange={(e) => void put({ waitingSeconds: Number(e.target.value) })}>
              {[0, 30, 60, 120, 300].map((n) => <option key={n} value={n}>{n === 0 ? L("מיד", "right away") : n < 60 ? L(`${n} שניות`, `${n} seconds`) : L(`${n / 60} דקות`, `${n / 60} min`)}</option>)}
            </Select>
          </label>
          <label className="row small" style={{ gap: "var(--sp-2)", paddingInlineStart: 26, flexWrap: "wrap" }}>
            {L("תזכורת לשאלות ללא תשובה", "Remind me about unanswered questions")}
            <Select value={s.questionReminderMinutes ?? 0} onChange={(e) => void put({ questionReminderMinutes: Number(e.target.value) })}>
              {[...new Set([0, 5, 10, 15, 30, 60, s.questionReminderMinutes ?? 0])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n === 0 ? L("כבוי", "Off") : L(`כל ${n} דקות`, `Every ${n} min`)}</option>)}
            </Select>
          </label>
          <label className="check" style={{ paddingInlineStart: 26 }}><input type="checkbox" checked={s.approveButtons ?? true} onChange={(e) => void put({ approveButtons: e.target.checked })} /> {L("כפתורי אשר / דחה בהתראה, גם בשעון חכם (צריך גישה \"מכל מקום\")", "Approve / Deny buttons on the notification, on a smartwatch too (needs \"Access from anywhere\")")}</label>
        </>
      )}
      <label className="check"><input type="checkbox" checked={s.runApproval ?? true} onChange={(e) => void put({ runApproval: e.target.checked })} /> {L("ריצות: כשריצה של תיבת המשימות מחכה לאישור", "Task runs: when a run waits for an approval")}</label>
      <label className="check"><input type="checkbox" checked={s.runFailed ?? true} onChange={(e) => void put({ runFailed: e.target.checked })} /> {L("ריצות: כשריצה נכשלת או נעצרת באמצע", "Task runs: when a run fails or stops short")}</label>
      <label className="check"><input type="checkbox" checked={s.runDone ?? false} onChange={(e) => void put({ runDone: e.target.checked })} /> {L("ריצות: גם כשריצה מסתיימת בהצלחה", "Task runs: also when a run finishes well")}</label>
      <label className="check"><input type="checkbox" checked={s.agents ?? true} onChange={(e) => void put({ agents: e.target.checked })} /> {L("סוכנים: כשסוכן משנה ברקע מסיים או נכשל, או מחכה לתשובה שלכם", "Agents: when a background sub-agent finishes or fails, or waits for your answer")}</label>
      <label className="check"><input type="checkbox" checked={s.includeText} onChange={(e) => void put({ includeText: e.target.checked })} /> {L("לכלול את תחילת התשובה בהתראה (עוברת דרך שרת ntfy)", "Include the start of the answer (it passes through the ntfy server)")}</label>
      <label className="row notify-min">
        {L("רק לעבודה שלקחה לפחות", "Only for work that took at least")}
        <Select value={s.minSeconds} onChange={(e) => void put({ minSeconds: Number(e.target.value) })}>
          {[0, 30, 60, 120, 300, 600].map((n) => <option key={n} value={n}>{n === 0 ? L("תמיד", "always") : n < 60 ? `${n} ${L("שניות", "s")}` : `${n / 60} ${L("דק׳", "min")}`}</option>)}
        </Select>
      </label>
      <div className="row">
        <button type="button" onClick={() => void test()}>{L("שלח התראת בדיקה", "Send a test")}</button>
        {msg && <span className="muted small">{msg}</span>}
      </div>
      {error && <p className="error small">{error}</p>}
    </section>
    {/* ntfy is an add-on now: KesherAI's phone app notifies by itself, so this is only for a phone without the app. */}
    <section className="card stack">
      <details open={s.ntfy.enabled}>
        <summary><strong>{L("הרחבה: ntfy", "Add-on: ntfy")}</strong> <span className="muted small">{s.ntfy.enabled ? L("פעיל", "on") : L("כבוי", "off")} · {L("לטלפון בלי האפליקציה של KesherAI (למשל iPhone)", "for a phone without KesherAI's app (an iPhone, say)")}</span></summary>
        <div className="stack" style={{ marginTop: 10 }}>
      <label className="check"><input type="checkbox" checked={s.ntfy.enabled} onChange={(e) => void put({ ntfy: { enabled: e.target.checked } })} /> {L("לטלפון, דרך האפליקציה החינמית ntfy", "On the phone, through the free ntfy app")}</label>
      {s.ntfy.enabled && (
        <div className="notify-phone">
          {qr && <img src={qr} alt={L("קוד QR להרשמה", "QR code to subscribe")} width={168} height={168} />}
          <ol className="muted small">
            <li>{L("התקינו את ntfy מ-Google Play או F-Droid (או App Store).", "Install ntfy from Google Play or F-Droid (or the App Store).")}</li>
            <li>{L("באפליקציה: + ← Subscribe to topic, והדביקו את שם הנושא:", "In the app: + → Subscribe to topic, and paste the topic name:")}</li>
            <li className="notify-topic">
              <code dir="ltr">{s.ntfy.topic}</code>
              <button type="button" onClick={() => void clipboardWrite(s.ntfy.topic ?? "").catch(() => undefined)}>{L("העתק", "Copy")}</button>
            </li>
            <li>{L("או סרקו את הקוד במצלמה של הטלפון.", "Or scan the code with the phone's camera.")}</li>
          </ol>
          <p className="muted small">{L("שם הנושא ארוך ואקראי, כך שרק מי שמכיר אותו מקבל את ההתראות. כברירת מחדל נשלחת רק כותרת השיחה, לא התוכן.", "The topic name is long and random, so only someone who knows it gets the notifications. By default only the chat's title is sent, not its content.")}</p>
        </div>
      )}
      <details>
        <summary className="muted small">{L("מתקדם", "Advanced")}</summary>
        <div className="stack">
          <label className="row">{L("שרת ntfy", "ntfy server")}<input dir="ltr" defaultValue={s.ntfy.server} onBlur={(e) => e.target.value !== s.ntfy.server && void put({ ntfy: { server: e.target.value } })} /></label>
          <div className="row"><button type="button" onClick={() => void put({ newTopic: true })}>{L("נושא חדש (הטלפון הישן יפסיק לקבל)", "New topic (the old phone stops getting them)")}</button></div>
        </div>
      </details>
        </div>
      </details>
    </section>
    </>
  );
}

interface PhoneApp { id: string; name: string; connected: boolean; push: boolean; at: string; plugin: boolean; permission?: boolean; live?: boolean; error?: string }

/**
 * On the computer: the phone apps that get KesherAI's notifications, and what each one said the last time it
 * opened: connected now, turned off, Android blocks its notifications, or the app needs an update. Nothing to
 * set up here; it is on by itself the first time the app opens.
 */
function PhoneApps() {
  const [phones, setPhones] = useState<PhoneApp[] | null>(null);
  useEffect(() => {
    const load = () => void api<{ phones?: unknown }>("/api/phone-push/phones").then((r) => setPhones(listOf<PhoneApp>(r?.phones)), () => setPhones(null));
    load();
    const t = window.setInterval(() => !document.hidden && load(), 5000);
    return () => window.clearInterval(t);
  }, []);
  // Not this computer (the phone itself shows its own card), or nothing to show yet.
  if (!phones) return null;
  const say = (p: PhoneApp) =>
    !p.plugin ? L("האפליקציה ישנה מדי להתראות משלה: עדכנו אותה (עדכונים ← האפליקציה בטלפון).", "The app is too old for its own notifications: update it (Updates → the phone app).")
    : p.error ? L(`הטלפון דיווח על תקלה: ${p.error}`, `The phone reported a problem: ${p.error}`)
    : p.permission === false ? L("אנדרואיד חוסם את ההתראות של KesherAI בטלפון הזה. הפעילו אותן בהגדרות הטלפון.", "Android blocks KesherAI's notifications on this phone. Turn them on in the phone's settings.")
    : p.connected ? L("🟢 מחובר עכשיו: התראות מגיעות ישירות לאפליקציה.", "🟢 Connected now: notifications go straight to the app.")
    : p.live ? L("⚪ פעיל, כרגע לא מחובר (הטלפון ישן או בלי רשת). ההתראה תגיע כשיתחבר.", "⚪ On, not connected right now (the phone sleeps or has no network). The notification arrives when it connects.")
    : L("כבוי בטלפון הזה. מפעילים באפליקציה: הגדרות ← התראות.", "Off on this phone. Turn it on in the app: Settings → Notifications.");
  return (
    <section className="card stack">
      <h2>{L("התראות לאפליקציה בטלפון", "Notifications to the phone app")}</h2>
      {phones.length === 0 ? (
        <p className="muted">{L("פתחו את אפליקציית KesherAI בטלפון: בפעם הראשונה היא מפעילה התראות בעצמה (אנדרואיד יבקש רשות פעם אחת), בלי ntfy ובלי הגדרות.", "Open the KesherAI app on the phone: the first time, it turns notifications on by itself (Android asks for permission once), with no ntfy and nothing to set up.")}</p>
      ) : (
        <ul className="al-list">
          {phones.map((p) => (
            <li key={p.id}><b dir="auto">{p.name}</b> <span className="muted" dir="auto">· {say(p)}</span></li>
          ))}
        </ul>
      )}
    </section>
  );
}
