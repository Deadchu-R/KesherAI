import { useEffect, useState } from "react";
import { agentBarOn, agentOverlayView, overlayMode, type AgentOverlayFrame, type OverlayMode } from "@kesher/shared";
import { api } from "./api";
import { startPolling } from "./poll";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { useAppearance } from "./appearance";
import { OPEN_WINDOW_SELECTOR, readAgentBarMode, writeAgentBarMode } from "./agent-bar-state";
import "./agent-overlay.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The agents' overlay as a green bar at the bottom of the app (the PC draws the same view as its always-on-top corner
 * window, apps/desktop/src/agent-overlay.ts): while self-work, a task-inbox run or a computer-control task acts on the
 * PC. Minimized it is one thin row above the phone's nav bar (green dot, "N agents working", chevron); expanded it is
 * a compact card (at most ~35% of the screen, its own scroll) with one line per run (title up to 2 lines, executor,
 * elapsed time, a small Stop) and "Pause all". A "–" button shrinks it further to a small corner dot (the count; a tap
 * opens the thin row), and with the setting "shrink by itself" (Settings > Task inbox) it becomes a dot after N quiet
 * seconds; a run that waits for the person opens the card by itself ({@link overlayMode}). It sits under any open
 * window or sheet and shows as the thin row while one is open; the size is kept in localStorage (agent-bar-state.ts).
 * Off by default (Roee, 06.12): it shows only with Settings > Appearance "running-agents bar" on (`agentBarOn`), and only
 * for agents that physically work on the PC (the server leaves cloud and remote-provider runs out, `runsOnPc`). While
 * hidden it renders nothing, so the page's room for it (agent-overlay.css `:has(.ao-bar)`) goes too. It only
 * reads `/api/agent-overlay` (every 4 s while the tab is open, 1 s tick for the clock), so it works the same on the
 * phone over remote. The view model is the pure `agentOverlayView` (packages/shared).
 */
export function AgentOverlayBar() {
  // Off unless turned on in Settings > Appearance (or the chat's change_look); while off it does not even poll.
  const barOn = agentBarOn(useAppearance());
  const [frame, setFrame] = useState<AgentOverlayFrame | undefined>();
  const [saved, setSaved] = useState<OverlayMode>(readAgentBarMode);
  const [windowOpen, setWindowOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  /** When the bar last changed or was touched (the quiet time for the auto-shrink counts from here). */
  const [touched, setTouched] = useState(() => Date.now());
  /** The waiting runs the person already saw (touching the bar dismisses them until a new one waits). */
  const [ack, setAck] = useState("");
  useEffect(() => {
    // Every page carries this bar, so it does not poll at all while the tab is hidden (startPolling, poll.ts).
    if (!barOn) {
      setFrame(undefined);
      return;
    }
    return startPolling(() => api<AgentOverlayFrame>("/api/agent-overlay").then(setFrame, () => setFrame(undefined)), 4000, { whenHidden: "pause" });
  }, [barOn]);
  // The bar has its own setting (appearance), so the PC window's on/off (`enabled`) does not hide it.
  const view = agentOverlayView(frame && { ...frame, enabled: barOn }, now);
  const runsKey = `${view.rows.map((r) => `${r.kind}:${r.id}`).join(",")}|${view.more}|${view.waitingKey}`;
  useEffect(() => { setTouched(Date.now()); }, [runsKey]);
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
  const mode = overlayMode({ saved, windowOpen, waiting: view.waitingKey && view.waitingKey !== ack ? view.waiting : 0, idleMs: now - touched, autoSec: view.autoMinSec });
  const min = mode !== "full";
  /** Saves a size the person chose, and counts it as a touch. */
  const choose = (m: OverlayMode) => {
    writeAgentBarMode(m);
    setSaved(m);
    setTouched(Date.now());
    setAck(view.waitingKey);
  };
  const toggle = () => choose(mode === "full" ? "row" : "full");
  const head = L(view.headHe, view.headEn);
  if (mode === "dot") {
    return (
      <button type="button" className="ao-pip" role="status" onClick={() => choose("row")} aria-label={`${head}: ${L("הרחב", "Expand")}`} title={head}>
        <span className="ao-dot" aria-hidden="true" />
        <bdi>{view.rows.length + view.more}</bdi>
      </button>
    );
  }
  return (
    <section className={`ao-bar${min ? " ao-min" : ""}`} role="status" aria-label={head}>
      <div className="ao-top">
        <button type="button" className="ao-head" aria-expanded={!min} onClick={toggle} aria-label={`${head}: ${min ? L("הרחב", "Expand") : L("מזער", "Minimize")}`}>
          <span className="ao-dot" aria-hidden="true" />
          <span className="ao-count" dir="auto">{head}</span>
          <span className="ao-chev" aria-hidden="true">{min ? "▴" : "▾"}</span>
        </button>
        <button type="button" className="ao-shrink" onClick={() => choose("dot")} aria-label={L("הקטן לנקודה", "Shrink to a dot")} title={L("הקטן לנקודה", "Shrink to a dot")}>–</button>
      </div>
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
  const [apps, setApps] = useState<string[]>([]);
  const [on, setOn] = useState<boolean | undefined>();
  const [auto, setAuto] = useState(0);
  useEffect(() => {
    void api<AgentOverlayFrame>("/api/agent-overlay").then((f) => { setOn(f.enabled); setApps(f.suggestionApps ?? []); setAuto(f.autoMinSec ?? 0); }, () => undefined);
  }, []);
  if (on === undefined) return null;
  const setAutoSec = (v: number) => void api<{ autoMinSec: number }>("/api/agent-overlay/settings", { method: "PUT", body: { autoMinSec: v } }).then((r) => setAuto(r.autoMinSec), (e: Error) => toast(e.message));
  const set = (v: boolean) => void api<{ enabled: boolean }>("/api/agent-overlay/settings", { method: "PUT", body: { on: v } }).then((r) => setOn(r.enabled), (e: Error) => toast(e.message));
  return (
    <>
      <label className="row small">
        <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} /> {L("חלון צף על המחשב כשסוכנים פועלים עליו לבד (הפס הירוק באפליקציה: הגדרות › מראה)", "Floating window on the PC while agents act on it by themselves (the in-app green bar: Settings › Appearance)")}
      </label>
      {on && <fieldset className="small">
        <legend>{L("הצעות בזמן מנוחה לפי כותרת החלון (מודל מקומי, Windows)", "Idle suggestions from the window title (local model, Windows)")}</legend>
        {Object.entries({ unity: "Unity", code: "VS Code", devenv: "Visual Studio" }).map(([name, label]) => (
          <label className="row" key={name}>
            <input type="checkbox" checked={apps.includes(name)} onChange={(e) => {
              const suggestionApps = e.target.checked ? [...apps, name] : apps.filter((a) => a !== name);
              void api("/api/agent-overlay/settings", { method: "PUT", body: { suggestionApps } }).then(() => setApps(suggestionApps), (err: Error) => toast(err.message));
            }} /> {label}
          </label>
        ))}
      </fieldset>}
      {on && (
        <label className="row small ao-auto">
          <span>{L("הקטנה לנקודה לבד אחרי", "Shrink to a dot by itself after")}</span>
          <select value={auto} onChange={(e) => setAutoSec(Number(e.target.value))} aria-label={L("הקטנה לנקודה לבד", "Shrink to a dot by itself")}>
            <option value={0}>{L("לעולם לא", "never")}</option>
            {[10, 30, 60, 300].map((n) => <option key={n} value={n}>{n < 60 ? `${n} ${L("שניות", "s")}` : `${n / 60} ${L("דקות", "min")}`}</option>)}
          </select>
        </label>
      )}
    </>
  );
}
