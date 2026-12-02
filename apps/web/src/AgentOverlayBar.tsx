import { useEffect, useState } from "react";
import { agentOverlayView, type AgentOverlayFrame } from "@kesher/shared";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import "./agent-overlay.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The agents' overlay as a slim bar at the top of the app (the PC draws the same view as its always-on-top corner
 * window, apps/desktop/src/agent-overlay.ts): while self-work, a task-inbox run or a computer-control task acts on the
 * PC, one line per run (short title, executor, elapsed time, Stop) and "Pause all". Hidden when nothing runs or the
 * setting is off. It only reads `/api/agent-overlay` (every 4 s while the tab is open, 1 s tick for the clock), so it
 * works the same on the phone over remote. The view model is the pure `agentOverlayView` (packages/shared).
 */
export function AgentOverlayBar() {
  const [frame, setFrame] = useState<AgentOverlayFrame | undefined>();
  // Narrow screens: the bar is one small pill ("🤖 2"); a tap opens the sheet with the runs, a tap outside closes it.
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const load = () => !document.hidden && void api<AgentOverlayFrame>("/api/agent-overlay").then(setFrame, () => setFrame(undefined));
    load();
    const poll = window.setInterval(load, 4000);
    return () => window.clearInterval(poll);
  }, []);
  const view = agentOverlayView(frame, now);
  useEffect(() => {
    if (!view.visible) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [view.visible]);
  if (!view.visible) return null;
  const act = (path: string, body: unknown) =>
    void api(path, { method: "POST", body }).then(
      () => api<AgentOverlayFrame>("/api/agent-overlay").then(setFrame, () => undefined),
      (e: Error) => toast(e.message),
    );
  const total = view.rows.length + view.more;
  return (
    <div className={`ao-bar${open ? " ao-open" : ""}`} role="status" aria-label={L(view.headHe, view.headEn)}>
      {open && <button type="button" className="ao-backdrop" aria-label={L("סגור", "Close")} onClick={() => setOpen(false)} />}
      <button type="button" className="ao-pill" aria-expanded={open} aria-label={`${L(view.headHe, view.headEn)}: ${total}`} onClick={() => setOpen((v) => !v)}>
        <span className="ao-dot" aria-hidden="true" /> 🤖 {total}
      </button>
      <div className="ao-list">
        {view.rows.map((r) => (
          <span key={`${r.kind}:${r.id}`} className="ao-run">
            <span className="ao-dot" aria-hidden="true" />
            <span className="ao-t" dir="auto">{r.title} · <bdi>{r.executor}</bdi> · <bdi>{r.elapsed}</bdi></span>
            <button type="button" onClick={() => act("/api/agent-overlay/stop", { kind: r.kind, id: r.id })} aria-label={`${L("עצור", "Stop")}: ${r.title}`}>■ {L("עצור", "Stop")}</button>
          </span>
        ))}
        {view.more > 0 && <span className="muted small">+{view.more}</span>}
        <button type="button" onClick={() => act("/api/agent-overlay/pause-all", {})}>⏸ {L("השהה הכול", "Pause all")}</button>
      </div>
    </div>
  );
}

/**
 * The setting that turns the overlay (the PC's corner window and this bar) on or off.
 */
export function AgentOverlayToggle() {
  const [on, setOn] = useState<boolean | undefined>();
  useEffect(() => {
    void api<AgentOverlayFrame>("/api/agent-overlay").then((f) => setOn(f.enabled), () => undefined);
  }, []);
  if (on === undefined) return null;
  const set = (v: boolean) => void api<{ enabled: boolean }>("/api/agent-overlay/settings", { method: "PUT", body: { on: v } }).then((r) => setOn(r.enabled), (e: Error) => toast(e.message));
  return (
    <label className="row small">
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} /> {L("חלון צף על המחשב (ופס בטלפון) כשסוכנים פועלים לבד", "Floating window on the PC (and a bar on the phone) while agents act by themselves")}
    </label>
  );
}
