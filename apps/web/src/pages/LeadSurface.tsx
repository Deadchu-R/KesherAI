import { closePanel, openSurface } from "../ArtifactPanel";
import { getLocale, he$ } from "../i18n";
import { useLeadLive } from "../lead-live";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { ApprovalCard, LeadLive } from "./LeadLive";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";
import { IconButton } from "../ui/IconButton";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The lead chat's card in a chat message (the `lead_status` tool, lead-surface.ts): the "what is waiting" counts, live
 * from the PC, and the approvals waiting, whose Approve / Deny act at once (no chat message, no model turn). Its open
 * button shows the whole live part in the side panel; on the phone (and in remote) the panel opens full screen.
 *
 * @param props - `item`: the lead-status item the tool made.
 */
export function LeadStatusCard({ item }: SurfaceCardProps) {
  const { panel, approvals } = useLeadLive();
  const w = panel.waiting.reduce((a, x) => a + x.count, 0);
  return (
    <Card variant="bare" className="item-card lead-surface-card">
      <div className="row">
        <span className="item-card-icon" aria-hidden="true">🧭</span>
        <span className="item-card-text grow" dir="auto">
          <strong>{L("שיחת ניהול", "Lead chat")}</strong>
          <small>{L(`${w} מחכות · ${panel.running.length} רצות · ${panel.needCount} צריכות אותך`, `${w} waiting · ${panel.running.length} running · ${panel.needCount} need you`)}</small>
        </span>
        <Button type="button" className="ghost" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("שיחת ניהול", "Lead chat")}`}>{L("פתיחה", "Open")} ›</Button>
      </div>
      {approvals.length > 0 && (
        <ul className="lead-list" aria-label={L("אישורים", "Approvals")}>
          {approvals.slice(0, 3).map((a) => <ApprovalCard key={a.requestId} a={a} />)}
          {approvals.length > 3 && <li className="muted small">{L(`ועוד ${approvals.length - 3} בפאנל`, `and ${approvals.length - 3} more in the panel`)}</li>}
        </ul>
      )}
    </Card>
  );
}

/**
 * The panel: the lead chat's live part (what is waiting, the decision cards, the daily summary, the approvals, the
 * channel to Claude and the task events), the same component as on #/lead, and a link to the lead chat itself.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function LeadStatusPanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <Button variant="quiet" className="artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">🧭 {L("שיחת ניהול", "Lead chat")}</strong>
        <a className="button" href="#/lead" onClick={closePanel}>{L("לשיחת הניהול", "Open the lead chat")}</a>
        <IconButton className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body">
        <LeadLive />
      </div>
    </div>
  );
}
