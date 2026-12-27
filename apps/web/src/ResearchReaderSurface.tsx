import { lazy, Suspense } from "react";
import { closePanel, openSurface } from "./ArtifactPanel";
import { getLocale } from "./i18n";
import { parseReader, statusText } from "./research-reader-surface";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { GeminiReaderCard } from "./settings/GeminiReaderCard";
import { Card } from "./ui/Look";
import { Button } from "./ui/Button";
import { IconButton } from "./ui/IconButton";

// The two research lists (library, designs, agents: ~25 KB gzip) load only when the panel opens, not with the chat card.
const ResearchTab = lazy(() => import("./pages/ResearchTab").then((m) => ({ default: m.ResearchTab })));

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/**
 * The reader's chat surface (design boards GeminiResearchReader): a card in the message with the status and the last
 * result, and the panel with the same page as Settings (status, Read now, the settings, the latest results). The logic is
 * in research-reader-surface.ts.
 *
 * @param props - `item`: the reader item the status tool made.
 */
export function ReaderCard({ item }: SurfaceCardProps) {
  const d = parseReader(safe(item.data));
  if (!d) return null;
  const st = statusText(d);
  const last = d.results.at(-1);
  return (
    <Card as="button" variant="bare" type="button" className="item-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("קורא מחקרי Gemini", "Gemini research reader")}`}>
      <span className="item-card-icon" aria-hidden="true">✦</span>
      <span className="item-card-text" dir="auto">
        <strong>{L("קורא מחקרי Gemini", "Gemini research reader")}</strong>
        <small>{L(st.he, st.en)}{last ? <> · <bdi>{last.title}</bdi></> : null}</small>
      </span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </Card>
  );
}

/**
 * The panel: the same card as in Settings, which asks the PC for its live state.
 *
 * @param props - `item`: the reader item (its saved state shows until the first answer); `full` / `onFull`: full screen.
 */
export function ReaderPanel({ item, full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <Button variant="quiet" className="artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">✦ {L("קורא מחקרי Gemini", "Gemini research reader")}</strong>
        <IconButton className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body">
        <GeminiReaderCard {...(parseReader(safe(item.data)) ? { initial: parseReader(safe(item.data))! } : {})} />
        <h3>🔬 {L("מחקרים", "Research")}</h3>
        <Suspense fallback={<p className="small muted">…</p>}><ResearchTab /></Suspense>
        <h3>🔭 {L("מחקרים מעמיקים", "Deep Research")}</h3>
        <Suspense fallback={<p className="small muted">…</p>}><ResearchTab mode="deep" /></Suspense>
      </div>
    </div>
  );
}

/** @returns The parsed JSON of an item's data, or undefined. */
function safe(data: unknown): unknown {
  try {
    return typeof data === "string" ? JSON.parse(data) : data;
  } catch {
    return undefined;
  }
}
