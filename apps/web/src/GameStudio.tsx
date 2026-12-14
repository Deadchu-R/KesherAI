import { useEffect, useMemo, useState } from "react";
import { getLocale, he$ } from "../i18n";
import "./GameStudio.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** One domain filter chip. */
interface Domain { id: string; label: { he: string; en: string }; color: string }

/** One step in the replay timeline. */
interface Step { id: string; at: string; domain: string; text: string; ok: boolean }

/** The four states the surface can be in. */
type State = "idle" | "live" | "replay" | "error";

const DOMAINS: readonly Domain[] = [
  { id: "all", label: { he: "הכל", en: "All" }, color: "#64748b" },
  { id: "code", label: { he: "קוד", en: "Code" }, color: "#0ea5e9" },
  { id: "scene", label: { he: "סצנה", en: "Scene" }, color: "#10b981" },
  { id: "asset", label: { he: "נכסים", en: "Assets" }, color: "#f59e0b" },
  { id: "build", label: { he: "בילד", en: "Build" }, color: "#ef4444" },
];

/**
 * Game Studio Live & Replay panel: shows a live feed of engine steps or replays them with a scrubber.
 * Domain filters narrow the timeline; works at 390px, 1280px and inside #in-chat with 44px touch targets.
 *
 * @param p.item - The surface item (unused for now; kept for the SurfacePanelProps contract).
 * @param p.full - Whether the panel is full-screen.
 * @param p.onFull - Toggles full-screen.
 */
export function GameStudioPanel({ item, full, onFull }: { item?: unknown; full?: boolean; onFull?: () => void }) {
  const [state, setState] = useState<State>("idle");
  const [domain, setDomain] = useState("all");
  const [steps, setSteps] = useState<readonly Step[]>([]);
  const [cursor, setCursor] = useState(0);
  const [err, setErr] = useState("");

  // Mock data for the four states; real wiring comes later through /api/games/studio.
  useEffect(() => {
    if (state === "idle") { setSteps([]); setCursor(0); setErr(""); return; }
    if (state === "error") { setErr(L("שגיאה בחיבור לסטודיו", "Studio connection failed")); return; }
    const base: Step[] = Array.from({ length: 12 }, (_, i) => ({
      id: `s${i}`,
      at: new Date(Date.now() - (12 - i) * 4000).toISOString(),
      domain: DOMAINS[(i % 4) + 1]!.id,
      text: L(`צעד ${i + 1} בסצנה`, `Step ${i + 1} in scene`),
      ok: i !== 7,
    }));
    setSteps(base);
    setCursor(base.length - 1);
  }, [state]);

  const filtered = useMemo(() => (domain === "all" ? steps : steps.filter((s) => s.domain === domain)), [steps, domain]);
  const current = filtered[cursor] ?? null;

  const btnClass = "gs-btn";
  const chipClass = (active: boolean) => `gs-chip${active ? " gs-chip-active" : ""}`;

  return (
    <div className="gs-panel" dir={getLocale() === "he" ? "rtl" : "ltr"}>
      <header className="gs-header">
        <h3 className="gs-title">{L("סטודיו משחקים", "Game Studio")}</h3>
        <div className="gs-actions">
          <button type="button" className={btnClass} onClick={() => setState("idle")}>{L("איפוס", "Reset")}</button>
          <button type="button" className={btnClass} onClick={() => setState("live")}>{L("שידור חי", "Live")}</button>
          <button type="button" className={btnClass} onClick={() => setState("replay")}>{L("שחזור", "Replay")}</button>
          <button type="button" className={btnClass} onClick={() => setState("error")}>{L("שגיאה", "Error")}</button>
          {onFull && <button type="button" className={btnClass} onClick={onFull}>{full ? L("צמצם", "Collapse") : L("הרחב", "Expand")}</button>}
        </div>
      </header>

      <nav className="gs-filters" aria-label={L("סינון תחומים", "Domain filters")}>
        {DOMAINS.map((d) => (
          <button
            key={d.id}
            type="button"
            className={chipClass(domain === d.id)}
            style={{ "--gs-chip-color": d.color } as React.CSSProperties}
            onClick={() => { setDomain(d.id); setCursor(0); }}
          >
            {L(d.label.he, d.label.en)}
          </button>
        ))}
      </nav>

      <section className="gs-body">
        {state === "idle" && <div className="gs-empty">{L("בחר מצב כדי להתחיל", "Pick a mode to start")}</div>}
        {state === "error" && <div className="gs-error" role="alert">{err || L("שגיאה לא ידועה", "Unknown error")}</div>}
        {(state === "live" || state === "replay") && (
          <>
            <div className="gs-stage">
              {current ? (
                <div className={`gs-step${current.ok ? "" : " gs-step-fail"}`}>
                  <span className="gs-step-domain" style={{ backgroundColor: DOMAINS.find((d) => d.id === current.domain)?.color }}>
                    {L(DOMAINS.find((d) => d.id === current.domain)?.label.he ?? "", DOMAINS.find((d) => d.id === current.domain)?.label.en ?? "")}
                  </span>
                  <span className="gs-step-text">{current.text}</span>
                  <time className="gs-step-time">{new Date(current.at).toLocaleTimeString(getLocale() === "he" ? "he-IL" : undefined)}</time>
                </div>
              ) : (
                <div className="gs-empty">{L("אין צעדים להצגה", "No steps to show")}</div>
              )}
            </div>

            {state === "replay" && (
              <div className="gs-scrubber">
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, filtered.length - 1)}
                  value={Math.min(cursor, Math.max(0, filtered.length - 1))}
                  onChange={(e) => setCursor(Number(e.target.value))}
                  aria-label={L("מחוון צעדים", "Step scrubber")}
                />
                <span className="gs-scrubber-label">{filtered.length ? `${cursor + 1}/${filtered.length}` : "0/0"}</span>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

/**
 * Small card shown in the chat message for the Game Studio surface.
 *
 * @param p.item - The surface item.
 * @param p.live - Whether the model is still working on this step.
 */
export function GameStudioCard({ item, live }: { item?: unknown; live?: boolean }) {
  return (
    <div className="gs-card" dir={getLocale() === "he" ? "rtl" : "ltr"}>
      <span className="gs-card-icon" aria-hidden>🎮</span>
      <span className="gs-card-title">{L("סטודיו משחקים", "Game Studio")}</span>
      {live && <span className="gs-card-live">{L("חי…", "Live…")}</span>}
    </div>
  );
}