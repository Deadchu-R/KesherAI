import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { closePanel, openSurface } from "./ArtifactPanel";
import { answerRows, shouldPoll, stepRows, type TestView } from "./watch-notify-test-view";
import type { AskAnswerRecord } from "@kesher/shared";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";
import { IconButton } from "./ui/IconButton";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Long words wrap inside their box instead of escaping it (390 px and 1280 px). */
const fit: CSSProperties = { minWidth: 0, overflowWrap: "anywhere" };

/** The mark of a step: waiting, worked, stopped here. */
const MARK = { wait: "…", ok: "✓", fail: "✕" } as const;

/**
 * "Send test notification" for the watch: sends a real test ask to the phone (and on to the watch) and shows the three
 * steps as they happen. Works on the PC and from the paired phone (same API, no chat message). The delay option gives
 * time to lock the phone, because a watch stays quiet while the phone is in use.
 *
 * @param props - `compact`: the chat card's shorter header.
 */
export function WatchNotifyTest({ compact = false }: { compact?: boolean }) {
  const he = getLocale() === "he";
  const [view, setView] = useState<TestView | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useRef("");
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  const read = useCallback(async () => {
    if (!id.current) return;
    try {
      const v = await api<TestView>(`/api/notifications/watch-test/${id.current}`);
      if (alive.current) setView(v);
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    }
  }, []);
  // While a step is waiting, ask again every 2 s (the phone and the watch answer on their own time).
  useEffect(() => {
    if (!shouldPoll(view)) return;
    const t = setInterval(() => void read(), 2000);
    return () => clearInterval(t);
  }, [view, read]);

  const send = async (delay: number) => {
    setBusy(true);
    setError("");
    setView(undefined);
    try {
      const r = await api<{ id: string }>("/api/notifications/watch-test", { method: "POST", body: { delay } });
      id.current = r.id;
      await read();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const rows = view ? stepRows(view, he) : [];
  return (
    <div className="stack watch-notify-test" style={{ gap: 6, minWidth: 0 }}>
      {!compact && <h3 dir="auto" style={{ ...fit, margin: 0 }}>{L("בדיקת התראה לשעון", "Watch notification test")}</h3>}
      <p className="muted small" dir="auto" style={fit}>
        {L("שולח התראת בקשה אמיתית לטלפון ומראה איפה היא עצרה. כדי שהשעון יציג אותה, נעלו את מסך הטלפון אחרי הלחיצה.", "Sends a real ask notification to the phone and shows where it stops. For the watch to show it, lock the phone screen after pressing.")}
      </p>
      <div className="row" style={{ gap: "var(--sp-2)", flexWrap: "wrap" }}>
        <Button variant="primary" className="watch-test-send" style={{ minHeight: 44 }} disabled={busy || shouldPoll(view)} onClick={() => void send(0)}>{L("שליחת התראת בדיקה", "Send test notification")}</Button>
        <Button className="watch-test-delay" style={{ minHeight: 44 }} disabled={busy || shouldPoll(view)} onClick={() => void send(10)}>{L("שליחה בעוד 10 שניות", "Send in 10 seconds")}</Button>
      </div>
      {rows.length > 0 && (
        <ol className="stack" style={{ listStyle: "none", margin: 0, padding: 0, gap: 6 }} aria-live="polite">
          {rows.map((r) => (
            <li key={r.title} className="row" style={{ gap: 8, alignItems: "flex-start", flexWrap: "nowrap" }}>
              <span aria-hidden="true" style={{ flexShrink: 0, width: 20, textAlign: "center" }} className={r.state === "fail" ? "error" : r.state === "ok" ? "ok" : "muted"}>{MARK[r.state]}</span>
              <span className="stack" style={{ ...fit, flex: 1, gap: 2 }}>
                <strong dir="auto" style={fit}>{r.title}</strong>
                <span className={r.state === "fail" ? "error small" : "muted small"} dir="auto" style={fit}>{r.text}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
      {error && <p className="error small" dir="auto" style={fit}>{L("הבדיקה לא רצה", "The test did not run")}: {error}</p>}
      <AnswersList />
    </div>
  );
}

/**
 * "Answered from your devices": the asks answered from the watch, the phone's notification or ntfy (the computer's
 * answers log, GET /api/notifications/answers), newest first, with a Refresh button. Never the step's text: what was
 * answered, from where, which device, when, and the ask's safe title.
 */
export function AnswersList() {
  const he = getLocale() === "he";
  const [list, setList] = useState<AskAnswerRecord[] | undefined>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const load = useCallback(async () => {
    setBusy(true);
    try {
      const r = await api<{ answers: AskAnswerRecord[] }>("/api/notifications/answers");
      if (alive.current) {
        setList(r.answers);
        setError("");
      }
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    }
    if (alive.current) setBusy(false);
  }, []);
  useEffect(() => void load(), [load]);
  const rows = answerRows(list, he);
  return (
    <section className="stack ask-answers" style={{ gap: 6, minWidth: 0, marginTop: 8 }} aria-label={L("נענו מהמכשירים", "Answered from your devices")}>
      <div className="row" style={{ gap: "var(--sp-2)", alignItems: "center", flexWrap: "nowrap" }}>
        <strong className="grow" dir="auto" style={fit}>{L("נענו מהמכשירים", "Answered from your devices")}</strong>
        <Button className="ghost small ask-answers-refresh" style={{ flexShrink: 0, minHeight: 44 }} disabled={busy} onClick={() => void load()}>{L("רענון", "Refresh")}</Button>
      </div>
      {list && !rows.length && <p className="muted small" dir="auto" style={fit}>{L("עוד לא נענתה בקשה מהשעון, מהטלפון או מ-ntfy (30 הימים האחרונים).", "No ask was answered from the watch, the phone or ntfy yet (last 30 days).")}</p>}
      {rows.length > 0 && (
        <ul className="stack" style={{ listStyle: "none", margin: 0, padding: 0, gap: 6 }}>
          {rows.map((r) => (
            <li key={r.key} className="stack" style={{ ...fit, gap: 2 }}>
              <span className="row" style={{ gap: 6, alignItems: "baseline", flexWrap: "wrap", minWidth: 0 }}>
                <span dir="auto" className={r.late ? "muted" : undefined} style={fit}>{r.line}</span>
                {r.high && <span className="pill bad small" style={{ flexShrink: 0 }}>{L("סיכון גבוה", "High risk")}</span>}
              </span>
              {r.title && <span className="small" dir="auto" style={fit}>{r.title}</span>}
              <span className="muted small" dir="auto" style={fit}>{r.meta}</span>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="error small" dir="auto" style={fit}>{L("לא נטען", "Could not load")}: {error}</p>}
    </section>
  );
}

/**
 * The chat's card for the `watch_notification_test` tool: the button and the steps inside the message (at most 560 px
 * wide), acting directly without a model turn. "Open" shows the same in the side panel (full screen on the phone).
 *
 * @param props - The item the tool made.
 */
export function WatchNotifyTestCard({ item }: SurfaceCardProps) {
  return (
    <Card as="section" variant="card" className="watch-notify-test-card" style={{ maxWidth: 560, width: "100%", boxSizing: "border-box", margin: "6px 0", minWidth: 0 }} aria-label={L("בדיקת התראה לשעון", "Watch notification test")}>
      <div className="row" style={{ gap: "var(--sp-2)", alignItems: "center", flexWrap: "nowrap" }}>
        <strong className="grow" dir="auto" style={fit}>⌚ {L("בדיקת התראה לשעון", "Watch notification test")}</strong>
        <Button className="ghost small" style={{ flexShrink: 0, minHeight: 44 }} onClick={() => openSurface(item)}>{L("פתיחה", "Open")} ›</Button>
      </div>
      <WatchNotifyTest compact />
    </Card>
  );
}

/**
 * The side panel (full screen on the phone): the same test.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function WatchNotifyTestPanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf watch-notify-test-panel">
      <div className="artifact-bar">
        <Button variant="quiet" className="artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto" style={fit}>⌚ {L("בדיקת התראה לשעון", "Watch notification test")}</strong>
        <IconButton className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body"><WatchNotifyTest compact /></div>
    </div>
  );
}
