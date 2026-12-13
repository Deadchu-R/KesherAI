import { useEffect, useState } from "react";
import { cacheClock, type TimedLike } from "../chat-status";
import { getLocale, he$ } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** "0:42" for 42 seconds. */
const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * The composer's prompt-cache chip (task r-20261203-34): a cloud server keeps the start of the prompt cached for
 * about 5 minutes after the last call (`cacheTtl` on the usage event, chat-status.ts `cacheClock`). In the last
 * minute it counts down, so a reply sent now is still cheap; once the cache ran out it says the next message reads
 * the whole prompt again. Silent otherwise, for local engines (no time limit) and for Anthropic (kept warm itself).
 * Reads only the chat's events; no request, no model turn.
 *
 * @param props.events - The chat's events.
 * @param props.busy - While the chat works the chip hides (the call in flight refreshes the cache).
 */
export function CacheChip(p: { events: readonly TimedLike[]; busy: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  const clock = p.busy ? undefined : cacheClock(p.events, now);
  const expired = clock?.state === "expired";
  const showingTime = clock && !expired;
  useEffect(() => {
      // A live countdown while there is time left (update each second), slower once it ran out.
      const t = setInterval(() => setNow(Date.now()), showingTime ? 1000 : 15_000);
      return () => clearInterval(t);
    }, [showingTime]);
    if (!clock) return null;
    const soon = clock.state === "soon";
    const label = expired
      ? L("זיכרון המטמון של הפרומפט נגמר: ההודעה הבאה תקרא שוב את כל הפרומפט במחיר מלא", "Prompt cache ran out: the next message reads the whole prompt again at full price")
      : L(`זיכרון המטמון של הפרומפט ${soon ? "עומד להיגמר" : "פעיל"}: נגמר בעוד ${mmss(clock.leftMs)} — הודעה עכשיו עדיין זולה`, `Prompt cache ${soon ? "about to run out" : "active"}: ends in ${mmss(clock.leftMs)} — a message now is still cheap`);
  return (
    <span className={`chip cache-chip ${clock.state}`} role="status" title={label} aria-label={label}>
      <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="9" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M8 6v3l2 1.5M6.5 2h3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
      </svg>
      <span className="cache-chip-text" dir={showingTime ? "ltr" : "auto"}>{showingTime ? mmss(clock.leftMs) : L("פג", "expired")}</span>
    </span>
  );
}
