/**
 * Game-Studio Mode as a chat surface: a compact card in the message stream and a full panel with the live studio UI.
 * Registered in surfaces.ts under id "game-studio".
 */
import { closePanel, openSurface } from "./ArtifactPanel";
import { getLocale, he$ } from "./i18n";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { GameStudio, type GameStudioState } from "./components/game-studio/GameStudio";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface StudioData {
  state?: GameStudioState;
  project?: string;
  lastAction?: string;
}

function parse(data?: string): StudioData | undefined {
  if (!data) return undefined;
  try {
    const obj = JSON.parse(data);
    if (obj && typeof obj === "object") return obj as StudioData;
  } catch {
    // ignore malformed payloads
  }
  return undefined;
}

/**
 * In-chat card: shows the current state and project name, one tap opens the full studio panel.
 * Touch target is the whole button (≥44 px tall via CSS).
 *
 * @param props - `item`: the surface item carrying the studio payload.
 */
export function GameStudioCard({ item }: SurfaceCardProps) {
  const d = parse(item.data);
  const state = d?.state ?? "idle";
  const project = d?.project;
  return (
    <button
      type="button"
      className="item-card"
      onClick={() => openSurface(item)}
      aria-label={`${L("פתיחת סטודיו משחקים", "Open Game Studio")}${project ? `: ${project}` : ""}`}
    >
      <span className="item-card-icon" aria-hidden="true"></span>
      <span className="item-card-text" dir="auto">
        <strong>{L("סטודיו משחקים", "Game Studio")}</strong>
        <small>{project ? `${project} · ${state}` : state}</small>
      </span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </button>
  );
}

/**
 * Full panel: the GameStudio component with header bar, back/close controls, and full-screen toggle.
 *
 * @param props - `item`: the surface item; `full` / `onFull`: full-screen state.
 */
export function GameStudioPanel({ item, full, onFull }: SurfacePanelProps) {
  const d = parse(item.data);
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto"> {L("סטודיו משחקים", "Game Studio")}{d?.project ? ` · ${d.project}` : ""}</strong>
        <button
          type="button"
          className="ghost artifact-wide-only"
          title={L("מסך מלא", "Full screen")}
          aria-label={L("מסך מלא", "Full screen")}
          aria-pressed={full}
          onClick={onFull}
        >
          ⛶
        </button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="fl-body">
        <GameStudio state={d?.state} project={d?.project} lastAction={d?.lastAction} />
      </div>
    </div>
  );
}