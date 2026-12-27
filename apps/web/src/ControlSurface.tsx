import { useEffect, useState } from "react";
import { api } from "./api";
import { closePanel, openSurface } from "./ArtifactPanel";
import { ControlLive, lineText } from "./ControlLive";
import { cardSteps, controlAskMessage } from "./control-surface";
import type { LiveState } from "./control-live-view";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

/** The computer-control surface (design ChatControlSurface): a card in the message, and the live view in the panel. */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The card in the message: "Computer control", one line, Open.
 *
 * @param props - `item`: the control item.
 */
export function ControlCard({ item, live }: SurfaceCardProps) {
  return (
    <>
      <ControlCardOpen item={item} live={live} />
      {live && <ControlStepStrip />}
    </>
  );
}

/**
 * The live part of the card while the model drives the browser or the computer (design "Browser step control card"):
 * the current step with its page, Pause / Take over / Stop, and the last 3 steps. It reads `GET /api/control/live`
 * every 2 seconds while it is on screen (only while the model's turn runs) and acts through the same calls as the live
 * view (ControlLive.tsx), never through the chat.
 */
function ControlStepStrip() {
  const [st, setSt] = useState<LiveState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    const read = () => !document.hidden && api<LiveState>("/api/control/live").then((s) => alive && setSt(s), () => undefined);
    void read();
    const id = setInterval(read, 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  if (!st) return null;
  const { now, recent } = cardSteps(st.log);
  const run = async (fn: () => Promise<Partial<LiveState>>) => {
    setBusy(true);
    try {
      const r = await fn();
      setSt((s) => (s ? { ...s, ...r } : s));
    } catch (e) {
      toast((e as Error).message);
    }
    setBusy(false);
  };
  const pause = () => run(() => api<{ paused: boolean }>("/api/control/pause", { method: "POST", body: { on: !st.paused } }));
  const takeOver = () => run(() => api<{ takenOver: boolean }>("/api/browser/takeover", { method: "POST", body: { on: !st.takenOver } }));
  const stop = () =>
    run(() =>
      Promise.all([api("/api/browser/stop", { method: "POST" }), api("/api/computer/stop", { method: "POST" })]).then(() => {
        toast(L("נעצר: הדפדפן והמחשב.", "Stopped: the browser and the computer."));
        return { browser: { ...st.browser, active: false }, computer: { ...st.computer, active: false } };
      }),
    );
  return (
    <Card variant="bare" className="item-card control-steps" role="group" aria-label={L("שליטה בצעדים", "Step control")}>
      <p className={`cl-now${st.paused ? " paused" : now ? " on" : ""}`} role="status" dir="auto">
        <span className="cl-k">{st.paused ? L("מושהה", "Paused") : st.takenOver ? L("אצלך", "Yours") : L("עכשיו", "Now")}</span>{" "}
        {now ? lineText(now) : L("עוד אין צעדים.", "No steps yet.")}
      </p>
      <div className="control-steps-buttons">
        <Button type="button" disabled={busy} onClick={() => void pause()}>{st.paused ? `▶ ${L("המשך", "Resume")}` : `⏸ ${L("השהיה", "Pause")}`}</Button>
        {st.browser.pane && <Button type="button" disabled={busy} onClick={() => void takeOver()}>{st.takenOver ? `↩ ${L("החזרה למודל", "Give back")}` : `✋ ${L("השתלטות", "Take over")}`}</Button>}
        <Button type="button" className="danger" disabled={busy} onClick={() => void stop()}>⏹ {L("עצור", "Stop")}</Button>
      </div>
      {recent.length > 0 && (
        <ol className="control-steps-list small muted">
          {recent.map((a) => (
            <li key={a.at} dir="auto" className={a.ok ? "" : "bad"}>{lineText(a)}</li>
          ))}
        </ol>
      )}
    </Card>
  );
}

/** The card's Open row: "Computer control", one line, Open. */
function ControlCardOpen({ item, live }: SurfaceCardProps) {
  return (
    <Card as="button" variant="bare" type="button" className="item-card control-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("שליטה במחשב", "Computer control")}`}>
      <span className="item-card-text">
        <strong>🖥 {L("שליטה במחשב", "Computer control")}</strong>
        <small className="muted">{live ? L("הסוכן עובד במחשב עכשיו: צפייה חיה ועצירה", "The agent is working on the computer: live view and Stop") : L("הצעדים והמסך של הסוכן", "The agent's steps and screen")}</small>
      </span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </Card>
  );
}

/**
 * The panel: the live view with its steps list and Stop (`ControlLive`), and "Ask about this" under it, which sends
 * the question to the chat (on the phone this is all there is besides Stop: view + ask).
 *
 * @param props - `item`: the control item (its chat is `convId`).
 */
export function ControlPanel({ item }: SurfacePanelProps) {
  const [ask, setAsk] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!ask.trim() || !item.convId) return;
    setBusy(true);
    try {
      await api(`/api/conversations/${encodeURIComponent(item.convId)}/messages`, { method: "POST", body: { text: controlAskMessage(ask, getLocale() === "he") } });
      toast(L("נשלח לצ'אט", "Sent to the chat"));
      setAsk("");
      if (matchMedia("(max-width: 700px)").matches) closePanel();
    } catch (e) {
      toast((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div className="control-sf">
      <header className="control-head">
        <b>🖥 {L("שליטה במחשב", "Computer control")}</b>
      </header>
      <div className="control-body">
        <ControlLive />
      </div>
      <form className="control-ask" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <input dir="auto" value={ask} maxLength={2000} onChange={(e) => setAsk(e.target.value)} placeholder={L("לשאול על מה שעל המסך…", "Ask about what is on the screen…")} aria-label={L("שאלה על המסך", "Ask about the screen")} />
        <Button variant="primary" type="submit" disabled={busy || !ask.trim()}>{L("שליחה", "Send")}</Button>
      </form>
    </div>
  );
}
