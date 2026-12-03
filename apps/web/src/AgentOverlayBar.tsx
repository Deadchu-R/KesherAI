import { useEffect, useState } from "react";
import { agentOverlayView, type AgentOverlayFrame } from "@kesher/shared";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { OPEN_WINDOW_SELECTOR, agentBarMinimized, readAgentBarMin, writeAgentBarMin } from "./agent-bar-state";
import "./agent-overlay.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The agents' overlay as a green bar at the bottom of the app (the PC draws the same view as its always-on-top corner
 * window, apps/desktop/src/agent-overlay.ts): while self-work, a task-inbox run or a computer-control task acts on the
 * PC. Minimized it is one thin row above the phone's nav bar (green dot, "N agents working", chevron); expanded it is
 * a compact card (at most ~35% of the screen, its own scroll) with one line per run (title up to 2 lines, executor,
 * elapsed time, a small Stop) and "Pause all". It sits under any open window or sheet and shows minimized while one is
 * open; the state is kept in localStorage (agent-bar-state.ts). Hidden when nothing runs or the setting is off. It only
 * reads `/api/agent-overlay` (every 4 s while the tab is open, 1 s tick for the clock), so it works the same on the
 * phone over remote. The view model is the pure `agentOverlayView` (packages/shared).
 */
export function AgentOverlayBar() {
  const [frame, setFrame] = useState<AgentOverlayFrame | undefined>();
  const [savedMin, setSavedMin] = useState(readAgentBarMin);
  const [windowOpen, setWindowOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const load = () => !document.hidden && void api<AgentOverlayFrame>("/api/agent-overlay").then(setFrame, () => setFrame(undefined));
    load();
    const poll = window.setInterval(load, 4000);
    return () => window.clearInterval(poll);
  }, []);
  const view = agentOverlayView(frame, now);
  // One 1 s tick while the bar shows: the elapsed clocks, and whether a window or sheet is open over the page.
  useEffect(() => {
    if (!view.visible) return;
    const tick = () => {
      setNow(Date.now());
      setWindowOpen(!!document.querySelector(OPEN_WINDOW_SELECTOR));
    };
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, [view.visible]);
  if (!view.visible) return null;
  const act = (path: string, body: unknown) =>
    void api(path, { method: "POST", body }).then(
      () => api<AgentOverlayFrame>("/api/agent-overlay").then(setFrame, () => undefined),
      (e: Error) => toast(e.message),
    );
  const min = agentBarMinimized(savedMin, windowOpen);
  const toggle = () => {
    writeAgentBarMin(!min);
    setSavedMin(!min);
  };
  const head = L(view.headHe, view.headEn);
  return (
    <section className={`ao-bar${min ? " ao-min" : ""}`} role="status" aria-label={head}>
      <button type="button" className="ao-head" aria-expanded={!min} onClick={toggle} aria-label={`${head}: ${min ? L("הרחב", "Expand") : L("מזער", "Minimize")}`}>
        <span className="ao-dot" aria-hidden="true" />
        <span className="ao-count" dir="auto">{head}</span>
        <span className="ao-chev" aria-hidden="true">{min ? "▴" : "▾"}</span>
      </button>
      {!min && (
        <div className="ao-list">
          {view.rows.map((r) => (
            <div key={`${r.kind}:${r.id}`} className="ao-run">
              <span className="ao-dot" aria-hidden="true" />
              <span className="ao-txt">
                <span className="ao-t" dir="auto">{r.title}</span>
                <span className="ao-meta small muted"><bdi>{r.executor}</bdi> · <bdi>{r.elapsed}</bdi></span>
              </span>
              <button type="button" className="ao-stop" onClick={() => act("/api/agent-overlay/stop", { kind: r.kind, id: r.id })} aria-label={`${L("עצור", "Stop")}: ${r.title}`}>■ {L("עצור", "Stop")}</button>
            </div>
          ))}
          <div className="ao-foot">
            {view.more > 0 && <span className="muted small">+{view.more}</span>}
            <button type="button" className="ao-stop" onClick={() => act("/api/agent-overlay/pause-all", {})}>⏸ {L("השהה הכול", "Pause all")}</button>
          </div>
        </div>
      )}
    </section>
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
