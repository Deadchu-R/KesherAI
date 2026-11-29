import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { toast } from "./library";
import { durationText } from "./flight-filters";
import { L, dayText, openPage } from "./travel-ui";
import { COMPARE_MAX, parseSaved, sparkPath, trackBody, type SavedData, type TrackForm, type TrackingData } from "./travel-saved";
import { today } from "./travel-page";
import "./travel-saved.css";

/**
 * The Travel page's "שמורים / Saved" tab (design boards TravelSaved, TravelSavedCompare, TravelSavedTrack; desktop +
 * phone): the options saved with ☆ (on the PC, `travel-saved.json`), ticks to compare 2-4 side by side, and on each
 * card a scheduled price tracking (every N hours or daily at a time, until a day, a target price and a drop share)
 * with its price sparkline. The tracking is a row of the unified Scheduled list too (change time, pause, cancel there).
 * Every action is its own API call (`/api/travel/saved…`), never the chat.
 */

/** The compare table of the chat surface, loaded on first use (it stays the surface's own lazy chunk). */
const CompareTable = lazy(() => import("./TravelCompare").then((m) => ({ default: m.CompareTable })));

/** @returns "every 6 h" / "daily 09:00" in the interface language. */
function whenText(when: string): string {
  const m = /^every (\d+) hours$/.exec(when);
  if (m) return L(`כל ${m[1]} שעות`, `every ${m[1]} h`);
  const d = /^daily (\d{2}:\d{2})$/.exec(when);
  return d ? L(`כל יום ב-${d[1]}`, `daily at ${d[1]}`) : when;
}

/** The price history line of a tracking. */
function Spark({ t }: { t: TrackingData }) {
  const path = sparkPath(t.history);
  if (!path) return null;
  const first = t.history[0]!.ils;
  const last = t.history[t.history.length - 1]!.ils;
  const down = last < first;
  return (
    <svg className={`ts-spark${down ? " down" : ""}`} viewBox="0 0 80 24" width="80" height="24" role="img" aria-label={L(`היסטוריית מחיר: מ-₪${first} ל-₪${last}`, `Price history: ₪${first} to ₪${last}`)}>
      <path d={path} fill="none" strokeWidth="2" />
    </svg>
  );
}

/** The tracking form under a card. */
function TrackEditor({ s, onDone }: { s: SavedData; onDone: () => void }) {
  const [f, setF] = useState<TrackForm>({ mode: "every", hours: 6, time: "09:00", until: "", target: s.card.ils !== undefined ? String(Math.round(s.card.ils * 0.9)) : "", percent: "" });
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const ERR = { hours: L("שעות: מספר שלם בין 1 ל-168", "Hours: a whole number from 1 to 168"), time: L("בחרו שעה", "Pick a time"), until: L("תאריך הסיום לא יכול להיות בעבר", "The last day cannot be in the past"), target: L("מחיר יעד: מספר חיובי", "Target: a positive number"), percent: L("אחוז ירידה: 1 עד 90", "Drop share: 1 to 90") };
  const set = (p: Partial<TrackForm>) => setF((x) => ({ ...x, ...p }));
  const save = async () => {
    const b = trackBody(f, today());
    if (!b.ok) return setErr(ERR[b.error]);
    setErr(undefined);
    setBusy(true);
    try {
      await api(`/api/travel/saved/${encodeURIComponent(s.id)}/track`, { method: "POST", body: b.body });
      toast(L("המעקב נשמר. הוא מופיע גם ברשימת המתוזמנים.", "Tracking saved. It is in the Scheduled list too."));
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ts-track">
      <div className="fl-seg" role="group" aria-label={L("תדירות", "How often")}>
        <button type="button" className={f.mode === "every" ? "on" : ""} aria-pressed={f.mode === "every"} onClick={() => set({ mode: "every" })}>{L("כל כמה שעות", "Every N hours")}</button>
        <button type="button" className={f.mode === "daily" ? "on" : ""} aria-pressed={f.mode === "daily"} onClick={() => set({ mode: "daily" })}>{L("פעם ביום", "Daily")}</button>
      </div>
      <div className="travel-grid">
        {f.mode === "every" ? (
          <label className="travel-field">{L("כל (שעות)", "Every (hours)")}<input type="number" min={1} max={168} inputMode="numeric" value={f.hours} onChange={(e) => set({ hours: Number(e.target.value) })} /></label>
        ) : (
          <label className="travel-field">{L("בשעה", "At")}<input type="time" value={f.time} onChange={(e) => set({ time: e.target.value })} /></label>
        )}
        <label className="travel-field">{L("עד תאריך (לא חובה)", "Until (optional)")}<input type="date" min={today()} value={f.until} onChange={(e) => set({ until: e.target.value })} /></label>
        <label className="travel-field">{L("מחיר יעד ₪ (לא חובה)", "Target ₪ (optional)")}<input type="number" min={1} inputMode="numeric" dir="ltr" value={f.target} onChange={(e) => set({ target: e.target.value })} /></label>
        <label className="travel-field">{L("או ירידה של % (לא חובה)", "Or a drop of % (optional)")}<input type="number" min={1} max={90} inputMode="numeric" dir="ltr" value={f.percent} placeholder="8" onChange={(e) => set({ percent: e.target.value })} /></label>
      </div>
      {err && <p className="travel-err small" role="alert" dir="auto">{err}</p>}
      <div className="fl-row">
        <button type="button" className="primary" disabled={busy} onClick={() => void save()}>🔔 {L("התחל מעקב", "Start tracking")}</button>
        <button type="button" className="ghost" onClick={onDone}>{L("ביטול", "Cancel")}</button>
      </div>
      <p className="small muted">{L("התראה למחשב ולטלפון כשהמחיר יורד מתחת ליעד או באחוז שבחרתם (פעם ביום לכל היותר).", "A notification on the computer and the phone when the price goes under the target or drops by your share (at most once a day).")}</p>
    </div>
  );
}

/** One saved card. */
function SavedCard({ s, ticked, canTick, onTick, reload }: { s: SavedData; ticked: boolean; canTick: boolean; onTick: () => void; reload: () => void }) {
  const [editing, setEditing] = useState(false);
  const [sure, setSure] = useState(false);
  const c = s.card;
  const t = s.tracking;
  const price = c.ils !== undefined ? `₪${c.ils.toLocaleString("en-US")}` : `${c.price.toLocaleString("en-US")} ${c.currency}`;
  const act = (path: string, method: "POST" | "DELETE") => void api(path, { method }).then(reload, (e: Error) => toast(e.message));
  return (
    <li className={`ts-card${ticked ? " on" : ""}`}>
      <div className="fl-row">
        <label className="travel-check ts-tick"><input type="checkbox" checked={ticked} disabled={!ticked && !canTick} onChange={onTick} /> <span className="sr-only">{L("להשוואה", "Compare")}</span></label>
        <span aria-hidden="true">{s.kind === "flight" ? "✈" : "🛏"}</span>
        <b dir="auto" className="fl-grow"><bdi>{c.name || s.title}</bdi></b>
        <b><bdi>{price}</bdi></b>
      </div>
      <div className="small muted" dir="auto"><bdi>{s.title}</bdi> · <bdi>{c.source}</bdi></div>
      {c.out && <div className="small" dir="ltr">{c.out.depart ?? "—"}{c.out.arrive ? ` → ${c.out.arrive}` : ""} · {c.out.stops === 0 ? L("ישירה", "Direct") : L(`${c.out.stops} עצירות`, `${c.out.stops} stop(s)`)}{c.out.minutes ? ` · ${durationText(c.out.minutes)}` : ""}{c.bags !== undefined ? ` · 🧳 ${c.bags ? "✓" : "✗"}` : ""}</div>}
      {c.nights !== undefined && <div className="small">{L(`${c.nights} לילות`, `${c.nights} nights`)}{c.rating !== undefined ? ` · ★ ${c.rating}` : ""}</div>}
      {t && !t.expired && (
        <div className="ts-status">
          <Spark t={t} />
          <div className="small fl-grow" dir="auto">
            🔔 {t.paused ? L("מושהה", "Paused") : whenText(t.when)}{t.until ? <> · {L("עד", "until")} <bdi>{dayText(t.until)}</bdi></> : null}{t.maxIls !== undefined ? <> · {L("יעד", "target")} <bdi>₪{t.maxIls}</bdi></> : null}{t.dropPercent !== undefined ? <> · <bdi>−{t.dropPercent}%</bdi></> : null}
            {t.lastResult && <div className="muted"><bdi>{t.lastResult}</bdi></div>}
          </div>
          <button type="button" className="ghost" onClick={() => act(`/api/travel/scheduled/${encodeURIComponent(t.id)}/${t.paused ? "resume" : "pause"}`, "POST")}>{t.paused ? L("המשך", "Resume") : L("השהיה", "Pause")}</button>
          <a className="small" href="#/scheduled">{L("במתוזמנים", "In Scheduled")}</a>
        </div>
      )}
      <div className="fl-row">
        <button type="button" onClick={() => setEditing(!editing)} aria-expanded={editing}>🔔 {t && !t.expired ? L("שנה מעקב", "Change tracking") : L("עקוב אחרי ירידת מחיר", "Track price drops")}</button>
        {c.url && <button type="button" className="ghost" onClick={() => openPage(c.url)}>{L("פתח באתר", "Open on the site")}</button>}
        <button type="button" className="ghost danger" onClick={() => (sure ? act(`/api/travel/saved/${encodeURIComponent(s.id)}`, "DELETE") : setSure(true))}>{sure ? L("בטוח? הסר", "Sure? Remove") : L("הסר", "Remove")}</button>
      </div>
      {editing && <TrackEditor s={s} onDone={() => (setEditing(false), reload())} />}
    </li>
  );
}

/** The Saved tab. */
export function SavedTab() {
  const [list, setList] = useState<SavedData[]>();
  const [ticked, setTicked] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);
  const load = useCallback(() => void api<{ saved: unknown }>("/api/travel/saved").then((r) => setList(parseSaved(r.saved)), (e: Error) => toast(e.message)), []);
  useEffect(load, [load]);
  if (!list) return <p className="muted small">{L("טוען…", "Loading…")}</p>;
  if (!list.length) return <p className="muted">{L("עוד לא שמרתם אפשרויות. הקישו ☆ שמור על כרטיס טיסה או לינה.", "Nothing saved yet. Tap ☆ Save on a flight or stay card.")}</p>;
  const chosen = ticked.map((id) => list.find((s) => s.id === id)).filter((s): s is SavedData => !!s);
  const tick = (id: string) => setTicked((t) => (t.includes(id) ? t.filter((x) => x !== id) : t.length < COMPARE_MAX ? [...t, id] : t));
  return (
    <section className="ts" aria-label={L("שמורים", "Saved")}>
      <div className="fl-row ts-bar">
        <span className="small muted">{L(`סמנו 2–${COMPARE_MAX} להשוואה`, `Tick 2–${COMPARE_MAX} to compare`)} · <bdi>{chosen.length}</bdi></span>
        <button type="button" className="primary" disabled={chosen.length < 2} onClick={() => setComparing(!comparing)} aria-expanded={comparing}>⚖ {L("השווה", "Compare")}</button>
      </div>
      {comparing && chosen.length >= 2 && <Suspense fallback={<p className="muted small">…</p>}><CompareTable items={chosen} /></Suspense>}
      <ul className="ts-list">
        {list.map((s) => <SavedCard key={s.id} s={s} ticked={ticked.includes(s.id)} canTick={ticked.length < COMPARE_MAX} onTick={() => tick(s.id)} reload={load} />)}
      </ul>
    </section>
  );
}
