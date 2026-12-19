import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** A `provider_handoff` event: the run moved from one model provider to another. */
export interface ProviderHandoffEvent {
  type: "provider_handoff";
  /** The provider that was leading before. */
  from: string;
  /** The provider that leads now. */
  to: string;
  /** Whether the new provider picked the work up where it stopped. */
  resume: "resumed" | "pending" | "failed";
  reason?: string;
}

const RESUME = ["resumed", "pending", "failed"] as const;

/**
 * Reads an event of unknown shape (a stored run, an older PC) as a handoff; undefined when it is not one.
 *
 * @param e - The raw event.
 */
export function parseProviderHandoff(e: unknown): ProviderHandoffEvent | undefined {
  if (!e || typeof e !== "object") return undefined;
  const r = e as Record<string, unknown>;
  if (r.type !== "provider_handoff" || typeof r.from !== "string" || typeof r.to !== "string") return undefined;
  const resume = RESUME.find((s) => s === r.resume) ?? "pending";
  return { type: "provider_handoff", from: r.from, to: r.to, resume, ...(typeof r.reason === "string" && r.reason ? { reason: r.reason } : {}) };
}

/**
 * The card in the chat and run views for a provider hand-off: old provider → new provider, and whether the work
 * resumed. Long names wrap (nothing overflows at 390 px).
 *
 * @param props.event - The hand-off event.
 */
export function ProviderHandoffCard({ event }: { event: ProviderHandoffEvent }) {
  const STATUS = {
    resumed: L("✅ ממשיך מאותה נקודה", "✅ Resumed"),
    pending: L("⏳ ממתין להמשך", "⏳ Waiting to resume"),
    failed: L("✋ ההמשך נכשל", "✋ Could not resume"),
  };
  return (
    <section className="card stack provider-handoff" role="status">
      <div className="provider-handoff-route" dir="auto">
        <bdi className="provider-handoff-from">{event.from}</bdi>
        <span aria-hidden="true"> → </span>
        <bdi className="provider-handoff-to">{event.to}</bdi>
      </div>
      <p className={`small provider-handoff-resume ${event.resume}`} dir="auto">{STATUS[event.resume]}</p>
      {event.reason && <p className="muted small provider-handoff-reason" dir="auto">{event.reason}</p>}
    </section>
  );
}

/**
 * The small "who leads now" badge for the run and chat headers.
 *
 * @param props.provider - The provider that leads now.
 */
export function ActiveLeadBadge({ provider }: { provider: string }) {
  return (
    <span className="chip active-lead-badge" title={L("המוביל כרגע", "Active lead")} dir="auto">
      👑 <bdi>{provider}</bdi>
    </span>
  );
}
