/** Figma comments inside the chat (the `figma_comments` tool): the card shows the open threads; the panel is the page. */
import { openSurface } from "./ArtifactPanel";
import { StatusCard, StatusPanel } from "./StatusSurfaceShell";
import { loadState } from "./status-surfaces-view";
import { filtered, threadsOf } from "./figma-comments-view";
import { FigmaCommentsBody, L, savedLink, useComments } from "./FigmaComments";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { Button } from "./ui/Button.js";

const title = () => L("תגובות Figma", "Figma comments");

/**
 * The chat's card.
 *
 * @param props - `item`: its data is the file's link ("" for the one used last).
 */
export function FigmaCommentsCard({ item }: SurfaceCardProps) {
  const link = item.data || savedLink();
  const { list, error, reload } = useComments(link);
  const open = filtered(threadsOf(list ?? []), "open");
  const state = link ? loadState(list, error, false) : "empty";
  return (
    <StatusCard item={item} icon="💬" title={title()} state={state} error={error} retry={reload} empty={L("פתח והדבק קישור לקובץ.", "Open it and paste the file's link.")} {...(list ? { stateWord: L(`${open.length} פתוחות`, `${open.length} open`), tone: open.length ? ("warn" as const) : ("good" as const) } : {})} action={{ label: L("פתח את כל התגובות", "Open all comments"), onClick: () => openSurface(item) }}>
      <div className="stack">
        {open.slice(0, 2).map((t) => (
          <div key={t.id} className="stack">
            <strong dir="auto">{t.author}</strong>
            <span dir="auto">{t.message.slice(0, 160)}</span>
          </div>
        ))}
        <Button type="button" onClick={reload}>{L("↻ רענון", "↻ Refresh")}</Button>
      </div>
    </StatusCard>
  );
}

/**
 * The side panel (full screen on a phone).
 *
 * @param props - `item`, `full` / `onFull`.
 */
export function FigmaCommentsPanel({ item, full, onFull }: SurfacePanelProps) {
  return (
    <StatusPanel icon="💬" title={title()} full={full} onFull={onFull} className="figma-comments-panel">
      <FigmaCommentsBody initialLink={item.data} />
    </StatusPanel>
  );
}
