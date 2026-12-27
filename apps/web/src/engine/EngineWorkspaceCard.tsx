/**
 * The workspace as a chat surface (research gemini-2026-11-30-game-engines-a-unity-like-work; board
 * EngineWorkspaceCard, desktop + phone): a card in the message that names the project, and a panel that holds the same
 * EngineWorkspace as the Games page. The panel reads the project's files through the Games page's own API, so it
 * works with the engine closed and from the phone in remote, and nothing in it needs a model turn.
 */
import { closePanel, openSurface } from "../ArtifactPanel";
import { getLocale, he$ } from "../i18n";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import "../panel-shell.css";
import { EngineWorkspace } from "./EngineWorkspace";
import { parseWorkspace } from "./workspace-surface";
import { Card } from "../ui/Look";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const ENGINE = { unity: "Unity", unreal: "Unreal", godot: "Godot" } as const;

/**
 * The card: the project's name and engine, one tap to open its workspace.
 *
 * @param props - `item`: the workspace item (its data is the project).
 */
export function WorkspaceCard({ item }: SurfaceCardProps) {
  const d = parseWorkspace(item.data);
  if (!d) return null;
  return (
    <Card as="button" variant="bare" type="button" className="item-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחת סביבת העבודה", "Open the workspace")}: ${d.name}`}>
      <span className="item-card-icon" aria-hidden="true">🧰</span>
      <span className="item-card-text" dir="auto">
        <strong>{L("סביבת עבודה", "Workspace")} · {d.name}</strong>
        <small>{ENGINE[d.engine]} · {L("סצנה, תצוגה, קונסולה, חומרים, אנימציה, גרפים וקוד", "scene, view, console, materials, animation, graphs and code")}</small>
      </span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </Card>
  );
}

/**
 * The panel: the workspace of the project, with a back button on a phone and full screen on a wide window.
 *
 * @param props - `item`: the workspace item; `full` / `onFull`: full screen.
 */
export function WorkspacePanel({ item, full, onFull }: SurfacePanelProps) {
  const d = parseWorkspace(item.data);
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <Button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">🧰 {L("סביבת עבודה", "Workspace")}{d ? ` · ${d.name}` : ""}</strong>
        <IconButton type="button" className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton type="button" className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body">
        {d ? <EngineWorkspace key={d.path} engine={d.engine} name={d.name} project={d.path} /> : <p className="muted">{L("אין נתוני פרויקט בכרטיס הזה.", "This card has no project data.")}</p>}
      </div>
    </div>
  );
}
