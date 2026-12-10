/**
 * Game-Dev Studio mode panel (surfaces.ts): full view beside the chat or full screen.
 * Shows engine/path isolation, tabular-nums metrics, and self-acting rigor/role controls.
 * RTL-safe with <bdi dir="ltr"> for engine paths and metric values. Touch targets >=44px.
 * No horizontal scroll at 390px or 1280px.
 */
import type { SurfacePanelProps } from "./surfaces";
import { GameDevStudioCard, type GameDevStudioData } from "./GameDevStudioCard";

export function GameDevStudioPanel({ item }: SurfacePanelProps) {
  return (
    <div className="gds-panel">
      <GameDevStudioCard item={item} />
    </div>
  );
}