import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const GB = 1024 ** 3;

/** What Kesher Companion reports (packages/companion/src/types.ts CompanionStatus; only what the page shows). */
interface CompanionStatus {
  companion: { version: string };
  app: { running: boolean; apiAnswering: boolean; version?: string };
  disk: { drive: string; freeBytes?: number; lowForUpdate: boolean };
  watchdog: { used: number; max: number; stoppedByUser: boolean };
  update: { phase: string; latest?: string; available?: boolean };
  autostart: boolean;
}

/** The commands the buttons send: the Companion allows only its own list. */
const BUTTONS: Array<{ id: string; he: string; en: string; primary?: boolean; needsApp?: boolean; wide?: boolean }> = [
  { id: "open", he: "פתח את KesherAI", en: "Open KesherAI", primary: true },
  { id: "repair", he: "תקן", en: "Repair" },
  { id: "restart", he: "הפעל מחדש", en: "Restart", needsApp: true },
  { id: "stop", he: "סגור", en: "Stop", needsApp: true },
  { id: "update", he: "התקן עדכון", en: "Install update", wide: true },
];

/**
 * Kesher Companion: the small PC program that keeps KesherAI running and can open, repair and update it even when
 * KesherAI is closed. This page shows its status and sends it commands through KesherAI's own relay
 * (`/api/companion/*`), so it works from the phone too. The same buttons are on the Companion's own window (the tray
 * icon), which stays available while KesherAI is down.
 */
export function CompanionPage() {
  const [s, setS] = useState<CompanionStatus | null>(null);
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState("");
  const load = useCallback(async () => {
    try {
      setS(await api<CompanionStatus>("/api/companion/status"));
      setGone(false);
    } catch {
      setGone(true);
    }
  }, []);
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 10_000);
    return () => { clearInterval(id); };
  }, [load]);

  /** Sends one command and shows the Companion's own answer in the page's language. */
  async function run(name: string, arg?: boolean) {
    setBusy(name);
    try {
      const r = await api<{ ok: boolean; say: { en: string; he: string }; status?: CompanionStatus }>("/api/companion/command", { method: "POST", body: { name, ...(arg === undefined ? {} : { arg }) } });
      toast(getLocale() === "he" ? r.say.he : r.say.en);
      if (r.status) setS(r.status);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  const up = !!s?.app.running;
  const state = !s ? L("בודק…", "Checking…") : !up ? L("סגור", "Closed") : s.app.apiAnswering ? L("רץ ועונה", "Running") : L("רץ אך לא עונה", "Running, not answering");
  return (
    <div className="page companion-page">
      <h1>Kesher Companion</h1>
      <a className="primary" href="#/lead" style={{ display: "inline-flex", alignItems: "center", minHeight: 44, padding: "0 14px", borderRadius: 10 }}>{L("🧭 שיחת ניהול: לפתוח, לעדכן או לתקן בשיחה", "🧭 Lead chat: open, update or repair by chat")}</a>
      <p className="muted">{L("תוכנה קטנה שרצה ברקע במחשב, גם כש-KesherAI סגור: פותחת, מתקנת ומעדכנת אותו, ומפעילה אותו מחדש אם קרס (עד 3 פעמים בשעה).", "A small program that runs on the PC even when KesherAI is closed: it opens, repairs and updates KesherAI, and restarts it after a crash (at most 3 times an hour).")}</p>
      {gone && <p className="muted" role="status">{L("ה-Companion לא רץ במחשב. פתחו אותו מתפריט התחל (Kesher Companion).", "The Companion is not running on the PC. Open it from the Start menu (Kesher Companion).")}</p>}
      {s && (
        <section className="card stack">
          <div className="row small"><span className="muted grow">KesherAI</span><strong>{state}</strong></div>
          <div className="row small"><span className="muted grow">{L("גרסה", "Version")}</span><strong dir="ltr">{s.app.version ?? "—"}</strong></div>
          <div className="row small"><span className="muted grow">{L("הדיסק הראשי", "System drive")}</span><strong dir="ltr">{s.disk.drive} {s.disk.freeBytes === undefined ? "?" : `${Math.round(s.disk.freeBytes / GB)} GB`}{s.disk.lowForUpdate ? " ⚠" : ""}</strong></div>
          <div className="row small"><span className="muted grow">{L("שומר־ראש", "Watchdog")}</span><strong>{s.watchdog.stoppedByUser ? L("כבוי (נסגר ידנית)", "Off (closed by you)") : L(`הפעלות מחדש בשעה האחרונה: ${s.watchdog.used}/${s.watchdog.max}`, `Restarts this hour: ${s.watchdog.used}/${s.watchdog.max}`)}</strong></div>
          <div className="row small"><span className="muted grow">{L("עדכון", "Update")}</span><strong>{s.update.phase !== "idle" && s.update.phase !== "error" ? s.update.phase : s.update.available ? L(`זמין ${s.update.latest ?? ""}`, `Available ${s.update.latest ?? ""}`) : L("מעודכן", "Up to date")}</strong></div>
        </section>
      )}
      <div className="companion-buttons" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        {BUTTONS.map((b) => (
          <button key={b.id} className={b.primary ? "primary" : ""} style={b.wide ? { gridColumn: "1 / -1" } : undefined} disabled={!!busy || gone || (b.needsApp && !up)} onClick={() => void run(b.id)}>
            {busy === b.id ? "…" : L(b.he, b.en)}
          </button>
        ))}
      </div>
      {s && (
        <label className="row" style={{ minHeight: 44, gap: 10 }}>
          <input type="checkbox" checked={s.autostart} disabled={!!busy || gone} onChange={(e) => void run("autostart", e.target.checked)} />
          <span>{L("התחל עם Windows", "Start with Windows")}</span>
        </label>
      )}
      <section className="card stack">
        <strong>{L("תפריט סמל המגש במחשב (ליד השעון)", "The PC's tray icon menu (by the clock)")}</strong>
        <ul className="small" style={{ margin: 0, paddingInlineStart: 18 }}>
          <li>{L("מצב: KesherAI רץ / סגור / לא עונה, וכמה מקום פנוי ב-C:", "Status: KesherAI running / closed / not answering, and free space on C:")}</li>
          <li>{L("פתח · הפעל מחדש · סגור · תקן · התקן עדכון", "Open · Restart · Stop · Repair · Install update")}</li>
          <li>{L("מצב מלא (חלון), התחל עם Windows, סגור את ה-Companion", "Full status (window), Start with Windows, Quit Companion")}</li>
        </ul>
        <span className="muted small">{L("צ'אט עם Claude Code דרך ה-Companion יגיע בשלב 2.", "Chat with Claude Code through the Companion comes in stage 2.")}</span>
      </section>
    </div>
  );
}
