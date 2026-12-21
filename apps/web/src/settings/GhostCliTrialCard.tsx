import type { InboxState, RelayReport, RelayRun } from "@kesher/shared";
import { getLocale, he$ } from "../i18n";
import { agoParts, hasTrialData, hourBandCell, hourBandLineParts, showHourBands, trialVerdict } from "./ghostcli-trial";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const locale = () => (getLocale() === "he" ? "he-IL" : "en-GB");

/** A time in the user's locale: the clock when it is today, the day with it otherwise. */
function when(ms: number): string {
  const d = new Date(ms);
  const opts: Intl.DateTimeFormatOptions = new Date().toDateString() === d.toDateString() ? { hour: "2-digit", minute: "2-digit", hour12: false } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false };
  return d.toLocaleString(locale(), opts);
}

/** "4 min ago" in words (the headline's age). */
function ago(minutes: number): string {
  const { unit, n } = agoParts(minutes);
  if (unit === "now") return L("ענה הרגע", "answered just now");
  const text = { min: L(`${n} דק׳`, `${n} min`), hour: L(`${n} שע׳`, `${n} h`), day: L(`${n} ימים`, `${n} d`) }[unit];
  return L(`ענה לפני ${text}`, `answered ${text} ago`);
}

/** The run's outcome in words and the colour class it gets. */
function outcome(status: RelayRun["status"]): { text: string; tone: "good" | "warn" | "bad" | "" } {
  switch (status) {
    case "done": return { text: L("הצליח", "done"), tone: "good" };
    case "partial": return { text: L("חלקי", "partial"), tone: "warn" };
    case "handed-off": return { text: L("הועבר הלאה", "handed off"), tone: "" };
    case "rate-limited": return { text: L("יותר מדי בקשות", "too many requests"), tone: "bad" };
    case "failed": return { text: L("נכשל", "failed"), tone: "bad" };
    case "declined": return { text: L("נדחה", "declined"), tone: "bad" };
    default: return { text: status, tone: "" };
  }
}

const modelName = (m: string) => m.replace(/^ghostcli\//, "");
const minutes = (ms: number) => Math.round(ms / 6000) / 10;

/**
 * Settings → Task inbox → GhostCLI trial: is the "unlimited" plan real (Roee, 25.11)? One headline (answering now, or
 * since when it does not), the counts of the attempts in the report, how many "too many requests" answers and when
 * the last one came, the average minutes, availability checks, the models that answered, the last check (ok, model, ms), the last 10 runs and the
 * results by 3-hour band of the day (8 coloured cells plus the best and weakest band). Read-only,
 * from `relay` in `GET /api/task-inbox`, so it shows the same on the phone in remote. Hidden before any run or check.
 *
 * @param p - The inbox's state.
 */
export function GhostCliTrialCard({ s }: { s: InboxState }) {
  const r: RelayReport | undefined = s.relay;
  if (!hasTrialData(r)) return null;
  const v = trialVerdict(r, Date.now());
  const head = {
    working: { tone: "good", text: v.kind === "working" ? L(`עובד כרגע · ${ago(v.minutesAgo)}`, `Working now · ${ago(v.minutesAgo)}`) : "" },
    down: { tone: "bad", text: v.kind === "down" ? L(`לא עונה מאז ${when(v.at)}`, `Not answering since ${when(v.at)}`) : "" },
    limited: { tone: "warn", text: v.kind === "limited" ? L(`ענה "יותר מדי בקשות" ב-${when(v.at)}`, `Said "too many requests" at ${when(v.at)}`) : "" },
    unknown: { tone: "", text: L("עדיין אין מספיק נתונים", "Not enough data yet") },
  }[v.kind];
  const counts: [string, string, number, string][] = [
    ["הרצות", "Runs", r.runs, ""],
    ["הצליחו", "Done", r.done, "good"],
    ["חלקי", "Partial", r.partial, "warn"],
    ["נכשלו", "Failed", r.failed, r.failed ? "bad" : ""],
    ["הועברו הלאה", "Handed off", r.handedOff, ""],
  ];
  const models = r.health?.answered ?? [];
  return (
    <div className="stack tinbox-trial">
      <h3>👻 {L("ניסיון GhostCLI: האם \"בלי הגבלה\" אמיתי?", "GhostCLI trial: is \"unlimited\" real?")}</h3>
      <p className={`tinbox-trial-head ${head.tone}`} dir="auto">{head.text}</p>
      <div className="tinbox-trial-counts">
        {counts.map(([he, en, n, tone]) => (
          <div key={en} className={tone}><b>{n}</b><span className="small muted">{L(he, en)}</span></div>
        ))}
        <div className={r.rateLimited ? "bad" : "good"}>
          <b>{r.rateLimited}</b>
          <span className="small muted">{L("יותר מדי בקשות", "Too many requests")}</span>
        </div>
      </div>
      <p className="small" dir="auto">
        {r.rateLimited && r.lastRateLimitAt ? L(`"יותר מדי בקשות" האחרון: ${when(r.lastRateLimitAt)}`, `Last "too many requests": ${when(r.lastRateLimitAt)}`) : L("לא נראתה מגבלה עד עכשיו", "No limit seen so far")}
      </p>
      <ul className="small tinbox-trial-facts">
        {r.byTask?.tasks ? (
          <li>
            {L(
              `לפי משימה: ${r.byTask.done} מתוך ${r.byTask.tasks} הושלמו${r.taskSuccessPctAll !== undefined ? ` · הצלחה בצד של GhostCLI: ${r.taskSuccessPctAll}%${r.taskSuccessPct !== undefined ? ` (המודל לבד: ${r.taskSuccessPct}%)` : ""}` : ""} · ${r.byTask.failed} נכשלו אצל המודל · ${r.byTask.server ?? 0} השרת לא השלים · ${r.byTask.limited} רק מגבלה · ${r.byTask.stopped} נעצרו על ידי KesherAI או על ידך (לא נספרות)`,
              `Per task: ${r.byTask.done} of ${r.byTask.tasks} done${r.taskSuccessPctAll !== undefined ? ` · GhostCLI's side: ${r.taskSuccessPctAll}%${r.taskSuccessPct !== undefined ? ` (the model alone: ${r.taskSuccessPct}%)` : ""}` : ""} · ${r.byTask.failed} failed by the model · ${r.byTask.server ?? 0} server did not complete · ${r.byTask.limited} only limited · ${r.byTask.stopped} stopped by KesherAI or you (not counted)`,
            )}
          </li>
        ) : null}
        {r.health && (
          <li>
            {L(`בדיקה אחרונה: ${r.health.ok ? "ענה" : "לא ענה"} · `, `Last check: ${r.health.ok ? "answered" : "no answer"} · `)}
            <bdi dir="ltr">{modelName(r.health.model)}</bdi>
            {` · ${r.health.ms} ms`}
          </li>
        )}
        {r.avgMinutes !== undefined &&<li>{L(`זמן ממוצע להרצה שהסתיימה: ${r.avgMinutes} דק׳`, `Average finished run: ${r.avgMinutes} min`)}</li>}
        {r.since && <li>{L(`מאז: ${when(r.since)}`, `Since: ${when(r.since)}`)}</li>}
        <li>{L(`בדיקות זמינות: ${r.probesOk} מתוך ${r.probes} ענו`, `Availability checks: ${r.probesOk} of ${r.probes} answered`)}</li>
        {models.length > 0 && <li>{L("מודלים שענו: ", "Models that answered: ")}{models.map((m, i) => <span key={m}>{i > 0 && ", "}<bdi dir="ltr">{modelName(m)}</bdi></span>)}</li>}
      </ul>
      {r.recent.length > 0 && (
        <>
          <h4 className="small muted">{L("10 ההרצות האחרונות", "Last 10 runs")}</h4>
          <ul className="tinbox-trial-runs">
            {r.recent.slice(0, 10).map((x) => {
              const o = outcome(x.status);
              return (
                <li key={`${x.id}-${x.at}`}>
                  <span className="muted">{when(x.at)}</span>
                  <bdi dir="ltr" className="tinbox-trial-task muted">{x.id}</bdi>
                  <bdi dir="ltr" className="tinbox-trial-model">{modelName(x.model)}</bdi>
                  <span className={o.tone}>{o.text}</span>
                  <span className="muted">{L(`${minutes(x.ms)} דק׳`, `${minutes(x.ms)} min`)}</span>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {showHourBands(r.byHour) && (
        <div className="tinbox-trial-hours" dir="auto">
          <div className="tinbox-trial-hourrow">
            {r.byHour.map((b) => {
              const c = hourBandCell(b);
              return (
                <div key={b.band} className="tinbox-trial-hour" style={{ background: c.color }}>
                  <bdi dir="ltr" className="tinbox-trial-hourlabel">{c.label}</bdi>
                  <span className="tinbox-trial-hourcount">{c.count}</span>
                </div>
              );
            })}
          </div>
          <p className="small muted tinbox-trial-hourline" dir="auto">
            {hourBandLineParts(r.byHour, L).map((p, i) => (p.band === undefined ? <span key={i}>{p.text}</span> : <bdi key={i} dir="ltr">{p.label}</bdi>))}
          </p>
        </div>
      )}
    </div>
  );
}
