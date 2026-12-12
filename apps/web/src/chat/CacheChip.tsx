import { useEffect, useMemo, useState } from "react";
import { cacheClock, chatStatus, type TimedLike, type UsageLike } from "../chat-status";
import { getLocale, he$ } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** "0:42" for 42 seconds. */
const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Formats a ratio as a percentage string, e.g. 0.42 -> "42%". */
const pct = (ratio: number | undefined) => (ratio === undefined ? "" : `${Math.round(ratio * 100)}%`);

/**
 * The composer's prompt-cache chip (task r-20261203-34): shows the live cache hit ratio and a TTL countdown when
 * the cache is about to expire. Silent when no usage data exists or while plenty of time remains.
 * Reads only the chat's events; no request, no model turn.
 *
 * @param props.events - The chat's events.
 * @param props.busy - While the chat works the chip hides the countdown (the call in flight refreshes the cache).
 */
export function CacheChip(p: { events: readonly TimedLike[]; busy: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  const clock = p.busy ? undefined : cacheClock(p.events, now);
  const soon = clock?.state === "soon";
  const ratio = useMemo(() => chatStatus(p.events as unknown as UsageLike[]).cacheHitRatio, [p.events]);
  useEffect(() => {
    // Every second while counting down, otherwise every 15 s (enough to notice the last minute begin).
    const t = setInterval(() => setNow(Date.now()), soon ? 1000 : 15_000);
    return () => clearInterval(t);
  }, [soon]);
  if (ratio === undefined && !clock) return null;
  const ratioText = pct(ratio);
  const label = soon
    ? L(`זיכרון המטמון של הפרומפט נגמר בעוד ${mmss(clock!.leftMs)}: הודעה עכשיו עדיין זולה`, `Prompt cache ends in ${mmss(clock!.leftMs)}: a message now is still cheap`)
    : clock
      ? L("זיכרון המטמון של הפרומפט נגמר: ההודעה הבאה תקרא שוב את כל הפרומפט במחיר מלא", "Prompt cache ran out: the next message reads the whole prompt again at full price")
      : L(`שיעור פגיעות מטמון: ${ratioText}`, `Cache hit ratio: ${ratioText}`);
  return (
    <span className={`chip cache-chip ${clock?.state ?? ""}`} role="status" title={label} aria-label={label}>
      <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="9" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M8 6v3l2 1.5M6.5 2h3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
      </svg>
      <span className="cache-chip-text" dir={soon ? "ltr" : "auto"}>
        {ratioText}
        {ratioText && clock ? " · " : ""}
        {clock ? (soon ? mmss(clock.leftMs) : L("פג", "expired")) : ""}
      </span>
    </span>
  );
}
