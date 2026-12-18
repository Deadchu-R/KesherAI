/**
 * Provider usage (r-20261202-43): one page with each provider's quota state, what is left per window, when it fills
 * again, and its recent failures by side (the provider's limit, our own guard, the model). The rows are the same quota
 * snapshot as the hub page and `kesher_quotas` (GET /api/provider-quotas); the failures are the "Why tasks fail"
 * summary (GET /api/task-inbox/failures). Refresh and the 7/30 day switch act directly, without the chat.
 *
 * Shown as the Task inbox's "Providers" tab and as a chat surface (card in the message, side panel, full screen).
 * Works at 390 px (rows wrap, every text breaks inside its box) and in remote (only these two API calls).
 */
import { useCallback, useEffect, useState } from "react";
import type { FailureSummary, ProviderQuota, QuotaDay } from "@kesher/shared";
import { closePanel, openSurface } from "./ArtifactPanel";
import { api } from "./api";
import { codeName, SIDE_TEXT } from "./FailureViews";
import { getLocale, he$ } from "./i18n";
import { barView, failuresOf, inWords, otherFailures, parseUsage, tokensToday, USAGE_SIDES, usageLine, type UsageData, type Words } from "./provider-usage";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { LoadingRows } from "./ui/StateViews";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const W = (w: Words) => L(w.he, w.en);

/** Each state's chip words. */
const STATE_TEXT: Record<ProviderQuota["state"], Words> = {
  ok: { he: "יש מקום", en: "Room left" },
  low: { he: "כמעט נגמר", en: "Low" },
  out: { he: "נגמר", en: "Out" },
  off: { he: "כבוי", en: "Off" },
  unknown: { he: "לא ידוע", en: "Unknown" },
};

/**
 * The page: reads both APIs, then shows one card per provider.
 *
 * @param props - `initial`: data to show until the first answer (the chat tool's snapshot).
 */
export function ProviderUsage({ initial }: { initial?: UsageData }) {
  const [data, setData] = useState<UsageData | undefined>(initial);
  const [days, setDays] = useState(initial?.failures?.days ?? 7);
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    setBad(false);
    try {
      const [q, f] = await Promise.all([api<{ items: unknown[] }>("/api/provider-quotas"), api<FailureSummary>(`/api/task-inbox/failures?days=${days}`).catch(() => undefined)]);
      setData(parseUsage({ items: q.items, failures: f, at: Date.now() }));
    } catch {
      setBad(true);
    } finally {
      setBusy(false);
    }
  }, [days]);
  useEffect(() => {
    void load();
  }, [load]);
  const now = Date.now();
  const groups: Array<{ key: ProviderQuota["group"]; title: Words }> = [
    { key: "tasks", title: { he: "סוכני המשימות", en: "Task agents" } },
    { key: "chat", title: { he: "עוזרי הצ'אט בענן", en: "Chat cloud helpers" } },
  ];
  const others = data ? otherFailures(data) : [];
  return (
    <section className="stack pu" aria-label={L("שימוש בספקים", "Provider usage")}>
      <div className="row wrap pu-head">
        <b className="grow pu-text">{L("שימוש ומכסות לפי ספק", "Usage and quotas by provider")}</b>
        <span className="row small" role="group" aria-label={L("חלון הכשלונות", "Failure window")}>
          {[7, 30].map((d) => (
            <button key={d} type="button" className={`chip-text${days === d ? " on" : ""}`} aria-pressed={days === d} onClick={() => setDays(d)}>{L(`${d} ימים`, `${d} days`)}</button>
          ))}
        </span>
        <button type="button" disabled={busy} onClick={() => void load()}>{busy ? L("מרענן…", "Refreshing…") : L("↻ רענון", "↻ Refresh")}</button>
      </div>
      {bad && <p className="small warn pu-text">{L("לא הצלחתי לקרוא את המכסות מהמחשב.", "Could not read the quotas from the PC.")}</p>}
      {data && data.at > 0 && <p className="small muted pu-text">{L("נקרא", "Read")} {new Date(data.at).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit" })} · {W(usageLine(data.items))}</p>}
      {!data && !bad && <LoadingRows what={L("את השימוש בספקים", "the provider usage")} />}
      {data && groups.map((g) => {
        const rows = data.items.filter((q) => q.group === g.key);
        if (!rows.length) return null;
        return (
          <div key={g.key} className="stack pu-group">
            <h3 className="pu-text">{W(g.title)}</h3>
            <div className="pu-grid">
              {rows.map((q) => <UsageRow key={q.id} q={q} sum={data.failures} now={now} />)}
            </div>
          </div>
        );
      })}
      {data?.failures && others.length > 0 && (
        <p className="small muted pu-text">
          {L("כשלונות של סוכנים בלי שורת מכסה:", "Failures of agents without a quota row:")} {others.map((e) => `${e.executor} ${e.total}`).join(" · ")}
        </p>
      )}
    </section>
  );
}

/** One provider's card: state, bars, the "nothing starts before" time, and its failures by side. */
function UsageRow({ q, sum, now }: { q: ProviderQuota; sum: FailureSummary | undefined; now: number }) {
  const fails = failuresOf(sum, q.id);
  return (
    <article className={`card stack pu-row ${q.state}`}>
      <div className="row wrap pu-row-head">
        <strong className="grow pu-text" dir="auto">{q.name}</strong>
        <span className={`tinbox-chip pu-state ${q.state}`}>{W(STATE_TEXT[q.state])}</span>
      </div>
      {q.bars.map((b, i) => {
        const v = barView(b, now);
        return (
          <div key={`${b.label}-${i}`} className="stack pu-bar">
            <div className="row wrap small">
              <span className="grow pu-text" dir="auto">{W(v.label)}</span>
              <span className="pu-text">{W(v.left)}</span>
            </div>
            {v.pct !== undefined && <meter min={0} max={100} low={20} high={21} optimum={100} value={v.pct} aria-label={`${W(v.label)}: ${W(v.left)}`} />}
            {v.reset && <span className="small muted pu-text">{W(v.reset)}</span>}
            {v.burn && <span className="small warn pu-text">{W(v.burn)}</span>}
          </div>
        );
      })}
      {!q.bars.length && <span className="small muted pu-text">{q.model ? <bdi>{q.model}</bdi> : L("אין מונה לספק הזה", "No counter for this provider")}</span>}
      {tokensToday(q.tokensToday) && <span className="small muted pu-text">{W(tokensToday(q.tokensToday)!)}</span>}
      {q.week && q.week.length > 1 && <WeekChart days={q.week} />}
      {typeof q.until === "number" && q.until > now && <span className="small warn pu-text">{L("שום דבר לא מתחיל", "Nothing starts")} {W(inWords(q.until, now))}</span>}
      {q.movedTo?.length ? <span className="small muted pu-text">{L("העבודה עברה אל:", "Work moved to:")} {q.movedTo.map((m) => `${m.name} (${m.tasks})`).join(", ")}</span> : null}
      {fails && (
        <div className="row wrap pu-fails" aria-label={L("כשלונות אחרונים", "Recent failures")}>
          {USAGE_SIDES.filter((s) => fails.bySide[s] > 0).map((s) => (
            <span key={s} className={`fail-chip ${s}`}><b>{L(SIDE_TEXT[s].he, SIDE_TEXT[s].en)}</b> {fails.bySide[s]}</span>
          ))}
          <span className="small muted pu-text">{L("הכי נפוץ:", "Most common:")} {codeName(fails.topCode)}</span>
        </div>
      )}
    </article>
  );
}

/**
 * The last days' use as small columns (Desk Hub's 7-day chart, r-20261215-149): tokens when the days report any, else
 * runs; today last. Each column's title and the list's label give the numbers for screen readers.
 */
function WeekChart({ days }: { days: QuotaDay[] }) {
  const byTokens = days.some((d) => (d.tokens ?? 0) > 0);
  const val = (d: QuotaDay) => (byTokens ? d.tokens ?? 0 : d.runs);
  const max = Math.max(1, ...days.map(val));
  const fmt = (d: QuotaDay) => (byTokens ? `${(d.tokens ?? 0).toLocaleString()} ${L("טוקנים", "tokens")}` : `${d.runs} ${L("הרצות", "runs")}`);
  const loc = getLocale() === "he" ? "he-IL" : "en-GB";
  const dayName = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(loc, { weekday: "narrow", timeZone: "UTC" });
  return (
    <ul className="pu-week" aria-label={L(`${days.length} הימים האחרונים`, `Last ${days.length} days`)}>
      {days.map((d, i) => (
        <li key={d.date} className={i === days.length - 1 ? "today" : undefined} title={`${d.date}: ${fmt(d)}`} aria-label={`${d.date}: ${fmt(d)}`}>
          <span className="pu-week-col" style={{ height: `${Math.round((val(d) / max) * 100)}%` }} />
          <span className="pu-week-day" aria-hidden="true">{dayName(d.date)}</span>
        </li>
      ))}
    </ul>
  );
}

/** @returns The parsed JSON of an item's data, or undefined. */
function safe(data: unknown): UsageData | undefined {
  try {
    return parseUsage(typeof data === "string" ? JSON.parse(data) : data);
  } catch {
    return undefined;
  }
}

/**
 * The card in the message: how many providers are out or low; a tap opens the panel.
 *
 * @param props - `item`: the usage item the `provider_usage` tool made.
 */
export function UsageCard({ item }: SurfaceCardProps) {
  const d = safe(item.data);
  if (!d) return null;
  return (
    <button type="button" className="item-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("שימוש בספקים", "Provider usage")}`}>
      <span className="item-card-icon" aria-hidden="true">📊</span>
      <span className="item-card-text" dir="auto">
        <strong>{L("שימוש בספקים", "Provider usage")}</strong>
        <small>{W(usageLine(d.items))}</small>
      </span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </button>
  );
}

/**
 * The panel: the same page as the Task inbox's Providers tab, live from the PC.
 *
 * @param props - `item`: the usage item (its snapshot shows until the first answer); `full` / `onFull`: full screen.
 */
export function UsagePanel({ item, full, onFull }: SurfacePanelProps) {
  const d = safe(item.data);
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">📊 {L("שימוש בספקים", "Provider usage")}</strong>
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="fl-body">
        <ProviderUsage {...(d ? { initial: d } : {})} />
      </div>
    </div>
  );
}
