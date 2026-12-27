import { getLocale, he$ } from "./i18n";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The pill's status: working (green dot), waiting for the person (amber), idle (grey). */
export type AgentPillStatus = "working" | "waiting" | "idle";

/** What the pill needs to draw; no state of its own (the bar keeps the mode). */
export interface AgentPillProps {
  status: AgentPillStatus;
  /** The label, already in the person's language ("2 agents working"). */
  label: string;
  /** The step or run counter, or undefined for none (drawn with tabular numbers, so it does not jitter). */
  count?: number;
  /** True while the card under it is open. */
  expanded: boolean;
  /** One tap: expand when minimized, minimize when expanded. */
  onToggle: () => void;
}

const ICON: Record<AgentPillStatus, string> = { working: "●", waiting: "◐", idle: "○" };

/**
 * The agent pill of the running-agents overlay: status icon, label, counter and one tap target that expands or
 * minimizes the overlay (r-20261206-22 / -25). Logical CSS (`.ao-pill`), so it mirrors in Hebrew; the label is
 * `dir="auto"` and the counter is isolated with `<bdi>` so digits keep their order in both directions.
 *
 * @param props - See {@link AgentPillProps}.
 */
export function AgentPill({ status, label, count, expanded, onToggle }: AgentPillProps) {
  return (
    <Button className={`ao-head ao-pill ao-pill-${status}`} aria-expanded={expanded} onClick={onToggle} aria-label={`${label}: ${expanded ? L("מזער", "Minimize") : L("הרחב", "Expand")}`}>
      <span className={`ao-dot ao-icon-${status}`} aria-hidden="true">{ICON[status]}</span>
      <span className="ao-count" dir="auto">{label}</span>
      {count !== undefined && <bdi className="ao-num">{count}</bdi>}
      <span className="ao-chev" aria-hidden="true">{expanded ? "▾" : "▴"}</span>
    </Button>
  );
}
