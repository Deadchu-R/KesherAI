/**
 * Game-Studio Mode UI (research gemini-2026-12-09-game-studio-mode-in-kesherai-c): a live engine visual, learning feed,
 * and four states (idle, building, playing, reviewing) in RTL Hebrew. Works at 390 px (phone), 1280 px (desktop) and
 * inside #in-chat with 44×44 px touch targets and zero horizontal overflow.
 */
import { getLocale, he$ } from "../../i18n";
import "./game-studio.css";

export type GameStudioState = "idle" | "building" | "playing" | "reviewing";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

const STATE_LABEL: Record<GameStudioState, { he: string; en: string }> = {
  idle: { he: "המתנה", en: "Idle" },
  building: { he: "בנייה", en: "Building" },
  playing: { he: "משחק", en: "Playing" },
  reviewing: { he: "סקירה", en: "Reviewing" },
};

const STATE_ICON: Record<GameStudioState, string> = {
  idle: "⏸",
  building: "🔨",
  playing: "▶",
  reviewing: "🔍",
};

interface Props {
  state?: GameStudioState;
  project?: string;
  lastAction?: string;
}

/**
 * The Game-Studio panel content: state bar, live viewport placeholder, learning feed, and action buttons.
 * All interactive elements are ≥44 px tall/wide for touch, and the layout uses `max-width: 100%` + `overflow-x: hidden`
 * to prevent horizontal scroll inside #in-chat or on a 390 px phone.
 *
 * @param props - `state`: one of the four studio states; `project`: the open project's name; `lastAction`: most recent agent action.
 */
export function GameStudio({ state = "idle", project, lastAction }: Props) {
  const label = STATE_LABEL[state];
  const icon = STATE_ICON[state];
  return (
    <div className="gs-root" dir={getLocale() === "he" ? "rtl" : "ltr"}>
      <header className="gs-header">
        <span className="gs-state-badge" aria-live="polite">
          <span className="gs-state-icon" aria-hidden="true">{icon}</span>
          <span>{L(label.he, label.en)}</span>
        </span>
        {project ? <strong className="gs-project" dir="auto">{project}</strong> : null}
      </header>

      <section className="gs-viewport" aria-label={L("תצוגת מנוע חיה", "Live engine visual")}>
        <div className="gs-viewport-inner">
          <p className="gs-viewport-placeholder">{L("תצוגת המנוע תופיע כאן כשהפרויקט פתוח.", "The engine view will appear here when the project is open.")}</p>
        </div>
      </section>

      <section className="gs-feed" aria-label={L("עדכוני למידה", "Learning feed")}>
        <h3 className="gs-feed-title">{L("מה נלמד עכשיו", "What’s being learned now")}</h3>
        <ul className="gs-feed-list">
          {lastAction ? <li className="gs-feed-item gs-feed-item--active">{lastAction}</li> : null}
          <li className="gs-feed-item">{L("אין עוד עדכונים.", "No more updates yet.")}</li>
        </ul>
      </section>

      <nav className="gs-actions" aria-label={L("פעולות סטודיו", "Studio actions")}>
        <button type="button" className="gs-btn" disabled={state === "building"}>
          {L("בנה", "Build")}
        </button>
        <button type="button" className="gs-btn" disabled={state !== "building"}>
          {L("הרץ", "Play")}
        </button>
        <button type="button" className="gs-btn" disabled={state === "idle"}>
          {L("סקור", "Review")}
        </button>
        <button type="button" className="gs-btn gs-btn--ghost">
          {L("איפוס", "Reset")}
        </button>
      </nav>
    </div>
  );
}