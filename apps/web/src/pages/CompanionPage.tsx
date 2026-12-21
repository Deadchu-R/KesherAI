import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { closePanel, openSurface } from "../ArtifactPanel";
import { CompanionChat } from "./CompanionChat";
import { CompanionPhoneLink } from "./CompanionPhoneLink";
import { CompanionConnection } from "./CompanionConnection";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { startPolling } from "../poll";
import { DEFAULT_DENYLIST, androidApiLevel, focusWarning } from "../settings/android-compat";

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
  /** process.platform of the computer the Companion runs on (older Companions do not send it: Windows). */
  system?: string;
}

/** The sign-in start switch's name for the Companion's own computer (not this browser's: the page may be on the phone). */
function autostartLabel(system: string | undefined): string {
  return !system || system === "win32" ? L("התחל עם Windows", "Start with Windows") : L("התחל כשאני נכנס למחשב", "Start when I sign in");
}

/** The commands the buttons send: the Companion allows only its own list. */
const BUTTONS: Array<{ id: string; he: string; en: string; primary?: boolean; needsApp?: boolean; wide?: boolean }> = [
  { id: "open", he: "פתח את KesherAI", en: "Open KesherAI", primary: true },
  { id: "repair", he: "תקן", en: "Repair" },
  { id: "restart", he: "הפעל מחדש", en: "Restart", needsApp: true },
  { id: "stop", he: "סגור", en: "Stop", needsApp: true },
  { id: "update", he: "התקן עדכון", en: "Install update", wide: true },
];

/** How the Companion's state reads in the page's language. */
function stateText(s: CompanionStatus | null): string {
  if (!s) return L("בודק…", "Checking…");
  return !s.app.running ? L("סגור", "Closed") : s.app.apiAnswering ? L("רץ ועונה", "Running") : L("רץ אך לא עונה", "Running, not answering");
}

/**
 * The Companion's live status, read now and every 10 s (through KesherAI's relay, so it also works from the phone).
 *
 * @returns The status (null until the first answer), whether the Companion is unreachable, and a reload.
 */
function useCompanion() {
  const [s, setS] = useState<CompanionStatus | null>(null);
  const [gone, setGone] = useState(false);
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
    // Slowed, not paused, while hidden: the Companion's state should be current when the window comes back.
    return startPolling(load, 10_000, { skipFirst: true });
  }, [load]);
  return { s, setS, gone };
}

/**
 * The chat's card for the Companion (the `companion_status` tool, companion-surface.ts): its state and version in one
 * line, live; Open shows the buttons in the side panel (full screen on the phone and in remote).
 *
 * @param props - `item`: the companion item the tool made.
 */
export function CompanionCard({ item }: SurfaceCardProps) {
  const { s, gone } = useCompanion();
  const sub = gone ? L("לא רץ במחשב", "Not running on the PC") : `${stateText(s)}${s?.app.version ? ` · ${s.app.version}` : ""}${s?.update.available ? ` · ${L("יש עדכון", "update available")}` : ""}`;
  return (
    <button type="button" className="item-card companion-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: Kesher Companion`}>
      <span className="item-card-icon" aria-hidden="true">🛟</span>
      <span className="item-card-text" dir="auto"><strong>Kesher Companion</strong><small>{sub}</small></span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </button>
  );
}

/**
 * The panel: the same status and buttons as the page, inside the chat, with a link to the page itself.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function CompanionPanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf companion-panel">
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">🛟 Kesher Companion</strong>
        <a className="button" href="#/companion" onClick={closePanel}>{L("לעמוד", "Open the page")}</a>
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="fl-body"><CompanionBody /></div>
    </div>
  );
}

/** The Companion page. */
export function CompanionPage() {
  return (
    <div className="page companion-page">
      <h1>Kesher Companion</h1>
      <CompanionBody />
    </div>
  );
}

/**
 * Kesher Companion: the small PC program that keeps KesherAI running and can open, repair and update it even when
 * KesherAI is closed. The status and buttons send commands through KesherAI's own relay
 * (`/api/companion/*`), so they work from the phone too, on the page and in the chat's panel. The same buttons are on
 * the Companion's own window (the tray icon), which stays available while KesherAI is down.
 */
function AndroidCompat() {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const api = androidApiLevel(ua);
  if (!/Android/.test(ua)) return null;
  const warn = focusWarning(api);
  const unknown = L("לא ידוע: בדקו בהגדרות", "Unknown: check in Settings");
  return (
    <section className="card stack">
      <strong>{L("בדיקת תאימות (דקה)", "Compatibility check (1 minute)")}</strong>
      <div className="row small"><span className="muted grow">{L("גרסת Android (API)", "Android SDK (API)")}</span><strong dir="ltr">{api ?? "?"}</strong></div>
      <div className="row small"><span className="muted grow">{L("ניפוי באג אלחוטי", "Wireless debugging")}</span><strong>{unknown}</strong></div>
      <div className="row small"><span className="muted grow">{L("נגישות", "Accessibility")}</span><strong>{unknown}</strong></div>
      <div className="row small"><span className="muted grow">{L("אפליקציות בנק ותשלום", "Banking and payment apps")}</span><strong>{L(`חסומות לאוטומציה (${DEFAULT_DENYLIST.length} חבילות)`, `Blocked from automation (${DEFAULT_DENYLIST.length} packages)`)}</strong></div>
      {warn && <p className="muted" role="status">⚠ {L(warn[0], warn[1])}</p>}
    </section>
  );
}

function CompanionBody() {
  const { s, setS, gone } = useCompanion();
  const [busy, setBusy] = useState("");
  const [connection, setConnection] = useState<{ available: boolean; address?: string; canReveal: boolean } | null>(null);
  useEffect(() => {
    void api<{ available: boolean; address?: string; canReveal: boolean }>("/api/companion/connection").then(setConnection, () => undefined);
  }, []);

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
  const state = stateText(s);
  return (
    <>
      <a className="primary companion-lead-link" href="#/lead">{L("🧭 שיחת ניהול: לפתוח, לעדכן או לתקן בשיחה", "🧭 Lead chat: open, update or repair by chat")}</a>
      <p className="muted">{L("תוכנה קטנה שרצה ברקע במחשב, גם כש-KesherAI סגור: פותחת, מתקנת ומעדכנת אותו, ומפעילה אותו מחדש אם קרס (עד 3 פעמים בשעה).", "A small program that runs on the PC even when KesherAI is closed: it opens, repairs and updates KesherAI, and restarts it after a crash (at most 3 times an hour).")}</p>
      <AndroidCompat />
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
      <div className="companion-buttons">
        {BUTTONS.map((b) => (
          <button key={b.id} className={b.primary ? "primary" : ""} style={b.wide ? { gridColumn: "1 / -1" } : undefined} disabled={!!busy || gone || (b.needsApp && !up)} onClick={() => void run(b.id)}>
            {busy === b.id ? "…" : L(b.he, b.en)}
          </button>
        ))}
      </div>
      {s && (
        <label className="row" style={{ minHeight: 44, gap: 10 }}>
          <input type="checkbox" checked={s.autostart} disabled={!!busy || gone} onChange={(e) => void run("autostart", e.target.checked)} />
          <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{autostartLabel(s.system)}</span>
        </label>
      )}
      <CompanionConnection connection={connection} live={s ? s.app.apiAnswering : gone ? false : null} />
      {!gone && <CompanionPhoneLink />}
      {/* The tray icon is Windows-only (tray.ts pickTray); macOS and Linux have no tray menu to describe. */}
      {(!s?.system || s.system === "win32") && <section className="card stack">
        <strong>{L("תפריט סמל המגש במחשב (ליד השעון)", "The PC's tray icon menu (by the clock)")}</strong>
        <ul className="small" style={{ margin: 0, paddingInlineStart: 18 }}>
          <li>{L("מצב: KesherAI רץ / סגור / לא עונה, וכמה מקום פנוי ב-C:", "Status: KesherAI running / closed / not answering, and free space on C:")}</li>
          <li>{L("פתח · הפעל מחדש · סגור · תקן · התקן עדכון", "Open · Restart · Stop · Repair · Install update")}</li>
          <li>{`${L("מצב מלא (חלון)", "Full status (window)")}, ${autostartLabel(s?.system)}, ${L("סגור את ה-Companion", "Quit Companion")}`}</li>
        </ul>
      </section>}
      {!gone && <CompanionChat />}
    </>
  );
}
