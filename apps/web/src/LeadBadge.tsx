/** The lead badge beside the menu entry (split from pages/LeadLive.tsx so the lead page loads only when opened). */
import { getLocale } from "./i18n";
import { useLeadLive } from "./lead-live";

/** The count of items that need the owner (approvals, failed tasks, tasks waiting for approval), beside the menu's pinned entry. */
export function LeadBadge() {
  const n = useLeadLive().panel.needCount;
  if (!n) return null;
  return <span className="nav-count lead-badge" aria-label={getLocale() === "he" ? `${n} צריכים אותך` : `${n} need you`}>{n}</span>;
}
