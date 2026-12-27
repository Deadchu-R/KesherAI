import { useState } from "react";
import { categoryLabel, ROUGH_MARK, ROUGH_WORK, TASK_CATEGORY_NAMES, sumRows, planForDeadline, WORK_SIZES, type InboxEta, type NeedEntry, type NeedReason, type PlanData, type SizePace, type TaskCategory, type WorkRow } from "@kesher/shared";
import { getLocale, he$ } from "../i18n";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** "~12 min" / "~1 h 5 min", in the page's language. */
function minutes(m: number): string {
  if (m < 60) return L(`~${m} דק׳`, `~${m} min`);
  const h = Math.floor(m / 60);
  return L(`~${h} שע׳`, `~${h} h`) + (m % 60 ? L(` ${m % 60} דק׳`, ` ${m % 60} min`) : "");
}

/** A finish time: the clock, with the date when it is not today. */
function finish(at: number): string {
  const d = new Date(at);
  const today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { ...(today ? {} : { day: "numeric", month: "numeric" }), hour: "2-digit", minute: "2-digit", hour12: false });
}

/** A task's "time left · done at" text. */
export function etaText(estMinutes: number, etaAt: number): string {
  return L(`נשאר ${minutes(estMinutes)} · סיום ${finish(etaAt)}`, `${minutes(estMinutes)} left · done ${finish(etaAt)}`);
}

const WHY: Record<NeedReason, [string, string]> = { decision: ["החלטה", "a decision"], login: ["התחברות", "a sign-in"], pc: ["בדיקה במכשיר אמיתי", "a check on the real device"], approval: ["אישור", "approval"] };

/** A count that opens into its list: category (when several), name and why. */
function Entries({ title, list, name, className }: { title: string; list: readonly NeedEntry[]; name?: (c: string) => string; className: string }) {
  return (
    <details>
      <summary className={className}>{title}</summary>
      <ul>
        {list.map((e) => <li key={e.id}>{name && <><bdi>{name(e.category)}</bdi> · </>}<bdi>{e.name}</bdi>{e.why && <span className="muted"> · {L(...WHY[e.why])}</span>}</li>)}
      </ul>
    </details>
  );
}

/** One category's (or the total) row: the time, its measured and by-size parts, and what waits for the owner. */
function Row({ r, label, pick, waits = [], name }: { r: WorkRow; label: string; pick?: { on: boolean; flip: () => void }; waits?: readonly NeedEntry[]; name?: (c: string) => string }) {
  const n = r.items.S + r.items.M + r.items.L;
  return (
    <div className="tinbox-eta-row">
      <label className={pick ? "tinbox-eta-pick" : undefined}>
        {pick && <input type="checkbox" checked={pick.on} onChange={pick.flip} />}
        <span><b><bdi>{label}</bdi></b> · {r.estMinutes ? L(`סביר ${minutes(r.estMinutes)} · 90% תוך ${minutes(r.highMinutes)}`, `likely ${minutes(r.estMinutes)} · 90% within ${minutes(r.highMinutes)}`) : L("אין מה לתזמן", "nothing to time")}</span>
      </label>
      {r.tasks > 0 && <div className="muted">{L(`נמדד: ${r.tasks} משימות בלוח · ${minutes(r.taskMinutes)}`, `Measured: ${r.tasks} board tasks · ${minutes(r.taskMinutes)}`)}</div>}
      {n > 0 && <div className="muted">{L(`לפי גודל: ${n} פריטים בלי משימה · ${minutes(r.itemMinutes)}`, `By size: ${n} items with no task · ${minutes(r.itemMinutes)}`)} <bdi>({WORK_SIZES.filter((s) => r.items[s]).map((s) => `${s} ${r.items[s]}`).join(", ")})</bdi></div>}
      {r.waiting > 0 && <Entries className="warn" list={waits} name={name} title={L(`מחכים לך: ${r.waiting} פריטים (לא בזמן)`, `Waiting for you: ${r.waiting} items (not in the time)`)} />}
    </div>
  );
}

/** A deadline typed for the ticked categories: agents needed, can it be met, and the Claude quota share. */
function Deadline({ data, categories, label }: { data: PlanData; categories: readonly string[]; label: string }) {
  const [text, setText] = useState("");
  const plan = text.trim() ? planForDeadline(data, text, categories, Date.now()) : undefined;
  const say = (s: { he: string; en: string }) => L(s.he, s.en);
  return (
    <div className="tinbox-eta-deadline">
      <label>
        <span>{L("מועד יעד", "Deadline")} · <bdi>{label}</bdi></span>
        <input type="text" dir="auto" maxLength={100} value={text} onChange={(e) => setText(e.target.value)} placeholder={L("עד מחר בבוקר", "by tomorrow 9:00")} />
      </label>
      {text.trim() && (
        <div role="status">
          {plan ? (
            <>
              <div><b>{L("עד", "By")} <bdi>{finish(plan.deadline)}</bdi></b></div>
              {plan.summary.map((s) => <div key={s.en} className={plan.verdict === "met" ? undefined : "warn"} dir="auto">{say(s)}</div>)}
              <div className="muted">{L("הנחות:", "Assumptions:")}</div>
              {plan.assumptions.map((s) => <div key={s.en} className="muted" dir="auto">{say(s)}</div>)}
            </>
          ) : <div className="warn">{L("לא זוהה מועד. למשל: עד מחר בבוקר, תוך 3 שעות, 24.12 בשעה 10:00.", "No deadline recognised. For example: by tomorrow 9:00, in 3 hours, 24.12 at 10:00.")}</div>}
        </div>
      )}
    </div>
  );
}

/** A size's likely time and 90th percentile. */
function paceText(p: SizePace): string {
  return L(`${minutes(Math.round(p.minutes))} (90% תוך ${minutes(Math.round(p.p90))})`, `${minutes(Math.round(p.minutes))} (90% within ${minutes(Math.round(p.p90))})`);
}

/** Where a size's minutes come from. */
function paceBasis(p: SizePace): string {
  if (p.basis === "measured") return L(`נמדד מ-${p.samples} משימות`, `measured from ${p.samples} tasks`);
  if (p.basis === "scaled") return L("מחושב מכל המשימות שהסתיימו", "worked out from all finished tasks");
  return L("ברירת מחדל, אין היסטוריה", "default, no history");
}

/**
 * The time left: for the tasks now listed, per whole category (open tasks and work-list items with no task), the total,
 * and the rough rows of work the list does not cover (shared rough-work.ts).
 *
 * @param eta - The server's estimates.
 * @param ids - The ids of the tasks the list shows now.
 */
export function TimeLeftCard({ eta, ids }: { eta: InboxEta; ids: readonly string[] }) {
  const listed = ids.flatMap((id) => (Object.hasOwn(eta.tasks, id) ? [eta.tasks[id]!] : []));
  const roll = eta.rollup;
  const [picked, setPicked] = useState<readonly string[]>([]);
  const set = roll?.categories.filter((c) => picked.includes(c.category)) ?? [];
  const flip = (c: string) => setPicked((p) => (p.includes(c) ? p.filter((x) => x !== c) : [...p, c]));
  const last = listed.reduce((a, b) => (b.etaAt > a.etaAt ? b : a), { estMinutes: 0, etaAt: 0 });
  const name = (c: string) => (Object.hasOwn(TASK_CATEGORY_NAMES, c) ? categoryLabel(c as TaskCategory, getLocale() === "he") : c === "other" ? L("אחר", "other") : c);
  return (
    <Card as="details" variant="card" className="small tinbox-timeleft" open>
      <summary>
        <b>{L("זמן שנותר (הערכה)", "Time left (estimate)")}</b>
        {listed.length > 0 && <span className="muted"> · {L(`פתוחות ברשימה: ${listed.length}`, `listed: ${listed.length} open`)} · {etaText(last.estMinutes, last.etaAt)}</span>}
      </summary>
      {roll ? (
        <>
          <Row r={roll.total} label={L("סך הכול", "Total")} waits={roll.needs?.needsYou} name={name} />
          {roll.needs?.built.length ? <Entries className="muted" list={roll.needs.built} name={name} title={L(`נבנו, נשאר רק לסמן ✅: ${roll.needs.built.length}`, `Built, only to be marked done: ${roll.needs.built.length}`)} /> : null}
          {set.length > 0
            ? <div className="tinbox-eta-set" role="status"><Row r={sumRows(set, Date.now())} waits={roll.needs?.needsYou.filter((e) => set.some((c) => c.category === e.category))} name={name} label={L(`נבחרו ${set.length}: ${set.map((c) => name(c.category)).join(" + ")}`, `${set.length} selected: ${set.map((c) => name(c.category)).join(" + ")}`)} /><Button className="link" onClick={() => setPicked([])}>{L("נקה בחירה", "Clear selection")}</Button></div>
            : <div className="muted">{L("סמן קטגוריות כדי לראות סכום של כמה יחד.", "Tick categories to see several summed together.")}</div>}
          {eta.plan && <Deadline data={eta.plan} categories={set.map((c) => c.category)} label={set.length ? set.map((c) => name(c.category)).join(" + ") : L("כל הקטגוריות", "all categories")} />}
          {roll.categories.map((c) => <Row key={c.category} r={c} waits={roll.needs?.needsYou.filter((e) => e.category === c.category)} label={name(c.category)} pick={{ on: picked.includes(c.category), flip: () => flip(c.category) }} />)}
          <div className="muted">{L("זמן עבודה של סוכן, משימה אחת בכל פעם. ", "Agent time, one task at a time. ")}{!roll.listRead && L("רשימת העבודה עוד לא נקראה: רק משימות בלוח.", "The work list is not read yet: board tasks only.")}</div>
          <div className="muted">{L("הטווח לפי הזמנים בפועל של משימות שהסתיימו, ומחושב מחדש בכל רענון.", "The range comes from the actual times of finished tasks and is recalculated on every refresh.")}{roll.accuracy && L(` תיקון לפי הערכה מול בפועל: ×${roll.accuracy.factor.toFixed(2)} (${roll.accuracy.runs} ריצות).`, ` Corrected by estimate against actual: ×${roll.accuracy.factor.toFixed(2)} (${roll.accuracy.runs} runs).`)}</div>
          {roll.listRead && <div className="muted">{L("זמן לפריט לפי גודל: ", "Time per item by size: ")}{WORK_SIZES.map((s) => <div key={s}><bdi>{s}</bdi>: <bdi>{paceText(roll.pace[s])}</bdi> · <bdi>{paceBasis(roll.pace[s])}</bdi></div>)}{Object.entries(roll.providers ?? {}).map(([p, sizes]) => <div key={p}><bdi dir="ltr">{p}</bdi>: {WORK_SIZES.filter((s) => sizes[s]).map((s) => `${s} ${paceText(sizes[s]!)}`).join(" · ")}</div>)}{L(`פריטים בלי סימון גודל נספרים כ-M (${roll.unmarked}); מה שנשאר מפריט שנבנה (🟨) כ-S.`, `Items with no size mark count as M (${roll.unmarked}); what is left of a built (🟨) item as S.`)}</div>}
        </>
      ) : eta.categories.map((c) => (
        <div key={c.category}><bdi>{name(c.category)}</bdi> · {L(`פתוחות: ${c.open}`, `${c.open} open`)} · {etaText(c.estMinutes, c.etaAt)}</div>
      ))}
      {ROUGH_WORK.filter((w) => w.category !== "16" || !roll?.categories.some((c) => c.coversRough)).map((w) => (
        <div key={w.category + w.name.en}>
          <div><bdi>{w.label}</bdi> · <bdi>{L(w.name.he, w.name.en)}</bdi> · {L(`~${w.hours} שעות סוכן`, `~${w.hours} agent-hours`)} · <span className="tinbox-chip">{L(ROUGH_MARK.he, ROUGH_MARK.en)}</span></div>
          <div className="muted">{L("בסיס: ", "Basis: ")}{L(w.basis.he, w.basis.en)} ({w.date})</div>
        </div>
      ))}
    </Card>
  );
}
