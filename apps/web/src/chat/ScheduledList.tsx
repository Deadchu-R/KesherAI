/**
 * Scheduled tasks (the model's `schedule_task`, packages/core/src/chat-schedule.ts): the "Scheduled" list in a chat's
 * header menu and the Settings › Scheduled page. Both read /api/scheduled, so the phone (remote) shows the same list.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { Menu, MenuItem, MenuLabel } from "../ui/Menu";
import { LineIcon } from "../ui/Glyph";
import {
  buildRepeat, filterCounts, fromLocalInput, mergeScheduled, parseRepeat, relativeParts, rowBase, toLocalInput, WEEK_DAYS,
  type PlanItem, type RepeatKind, type RepeatParts, type ScheduledFilter, type ScheduledRow, type TaskItem, type TimerItem, type WatchItem,
} from "./scheduled-merge";
import { bilingualError } from "./gate-view";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";
import { Select } from "../ui/Select";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** A server error in the interface language (the gate's routes send Hebrew too). */
const errText = (e: unknown) => {
  const t = bilingualError(e);
  return L(t.he, t.en);
};

/** What "change time" sends: a time, a repeat rule, or (a plan step) "when the game / heavy app closes". */
type TimeBody = { at: string } | { when: string } | { afterFree: true };

/** One scheduled task as the computer lists it. */
export interface ScheduledItem {
  id: string;
  convId: string;
  convTitle: string;
  name: string;
  prompt: string;
  /** The schedule in the fixed grammar ("daily 08:30"). */
  when: string;
  /** Next run (ms). */
  due: number;
  paused?: boolean;
  newChat?: boolean;
  lastRun?: number;
  lastResult?: string;
}

const DAYS_HE: Record<string, string> = { sun: "ראשון", mon: "שני", tue: "שלישי", wed: "רביעי", thu: "חמישי", fri: "שישי", sat: "שבת" };

/** @returns The schedule in words ("every day 08:30", "כל יום 08:30"). */
export function describeWhen(when: string): string {
  const he = getLocale() === "he";
  let m: RegExpExecArray | null;
  if ((m = /^daily (\S+)$/.exec(when))) return he ? `כל יום ${m[1]}` : `every day ${m[1]}`;
  if ((m = /^weekdays (\S+)$/.exec(when))) return he ? `ימי חול ${m[1]}` : `weekdays ${m[1]}`;
  if ((m = /^weekly (\w+) (\S+)$/.exec(when))) return he ? `כל יום ${DAYS_HE[m[1]!] ?? m[1]} ${m[2]}` : `every ${m[1]} ${m[2]}`;
  if ((m = /^every (\d+) hours$/.exec(when))) return he ? `כל ${m[1]} שעות` : `every ${m[1]} h`;
  return new Date(when).toLocaleString(he ? "he-IL" : undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** @returns A time as "today 08:30" / "Mon 08:30" in the interface language. */
function stamp(ms: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString(getLocale() === "he" ? "he-IL" : undefined, { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === new Date().toDateString()) return `${L("היום", "today")} ${time}`;
  return `${d.toLocaleDateString(getLocale() === "he" ? "he-IL" : undefined, { weekday: "short", day: "numeric", month: "short" })} ${time}`;
}

/** @returns "OK" / "Late" / "Failed" for a last result. */
function resultText(r?: string): string {
  if (!r) return L("עוד לא רץ", "not run yet");
  if (r === "ok") return L("הצליח", "ran");
  if (r === "late") return L("רץ באיחור", "ran late");
  return L("נכשל", "failed");
}

/**
 * The scheduled tasks of one chat (or all), kept fresh, with the actions.
 *
 * @param convId - A chat's id; none for all of them.
 */
export function useScheduled(convId?: string) {
  const [items, setItems] = useState<ScheduledItem[] | undefined>();
  const load = useCallback(
    () => void api<{ scheduled: ScheduledItem[] }>(`/api/scheduled${convId ? `?conv=${encodeURIComponent(convId)}` : ""}`).then((r) => setItems(r.scheduled), () => undefined),
    [convId],
  );
  useEffect(() => {
    const tick = () => !document.hidden && load();
    load();
    const t = window.setInterval(tick, 30_000);
    addEventListener("focus", tick);
    return () => (window.clearInterval(t), removeEventListener("focus", tick));
  }, [load]);
  /** Pause, resume, run now or delete one; then look again. */
  const act = (id: string, action: "pause" | "resume" | "run" | "delete") =>
    void (action === "delete" ? api(`/api/scheduled/${encodeURIComponent(id)}`, { method: "DELETE" }) : api(`/api/scheduled/${encodeURIComponent(id)}/${action}`, { method: "POST" })).then(
      () => (action === "run" && toast(L("רץ עכשיו", "Running now")), load()),
      (e: Error) => toast(e.message),
    );
  return { items, act };
}

/**
 * The chat header's "Scheduled" list, next to the timers' bell: shown only when the chat has scheduled tasks.
 *
 * @param props.convId - The chat.
 */
export function ScheduledButton({ convId }: { convId: string }) {
  const { items, act } = useScheduled(convId);
  if (!items?.length) return null;
  return (
    <Menu
      trigger={<><LineIcon name="calendar" size={16} /> {items.length}</>}
      triggerClassName="pane-btn scheduled-btn"
      title={L("משימות מתוזמנות בצ'אט הזה", "Scheduled tasks in this chat")}
      aria-label={L("משימות מתוזמנות", "Scheduled tasks")}
      popClassName="bar-pop"
    >
      <MenuLabel>{L("משימות מתוזמנות", "Scheduled")}</MenuLabel>
      {items.map((x) => (
        <MenuItem key={x.id} keepOpen icon={<LineIcon name={x.paused ? "play" : "stop"} size={14} />} title={x.paused ? L("המשך", "Resume") : L("השהיה", "Pause")} end={x.paused ? L("מושהה", "paused") : stamp(x.due)} onSelect={() => act(x.id, x.paused ? "resume" : "pause")} dir="auto">
          {x.name} · {describeWhen(x.when)}
        </MenuItem>
      ))}
      <MenuItem href="#/scheduled" icon={<LineIcon name="calendar" size={14} />}>
        {L("כל המשימות המתוזמנות", "All scheduled tasks")}
      </MenuItem>
    </Menu>
  );
}

/** The sources of the unified list, kept fresh, with the actions of every row (computer and phone alike). */
function useScheduledAll() {
  const [tasks, setTasks] = useState<TaskItem[] | undefined>();
  const [timers, setTimers] = useState<TimerItem[] | undefined>();
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [watches, setWatches] = useState<WatchItem[]>([]);
  const load = useCallback(() => {
    void api<{ scheduled: TaskItem[] }>("/api/scheduled").then((r) => setTasks(r.scheduled), () => undefined);
    void api<{ timers: TimerItem[] }>("/api/timers").then((r) => setTimers(r.timers), () => undefined);
    // The gate's scheduled plan steps (an older computer without the route: none).
    void api<{ items: PlanItem[] }>("/api/gate/scheduled").then((r) => setPlans(r.items), () => setPlans([]));
    // The Travel page's price trackings (an older computer without the route: none).
    void api<{ items: WatchItem[] }>("/api/travel/scheduled").then((r) => setWatches(r.items), () => setWatches([]));
  }, []);
  useEffect(() => {
    const tick = () => !document.hidden && load();
    load();
    const t = window.setInterval(tick, 30_000);
    addEventListener("focus", tick);
    return () => (window.clearInterval(t), removeEventListener("focus", tick));
  }, [load]);
  /** Pause, resume, run now or cancel one row; then look again. */
  const act = (r: ScheduledRow, action: "pause" | "resume" | "run" | "delete") => {
    const id = encodeURIComponent(r.id);
    const base = rowBase(r);
    void (action === "delete" ? api(`${base}/${id}`, { method: "DELETE" }) : api(`${base}/${id}/${action}`, { method: "POST" })).then(
      () => (action === "run" && toast(L("רץ עכשיו", "Running now")), load()),
      (e: Error) => toast(e.message),
    );
  };
  /** Sends a new time (`{at}`) or schedule (`{when}`); the server's 400 says what to fix. @returns Whether it was saved. */
  const change = (r: ScheduledRow, body: TimeBody) =>
    api(`${rowBase(r)}/${encodeURIComponent(r.id)}/reschedule`, { method: "POST", body }).then(
      () => (toast(L("הזמן עודכן", "Time changed")), load(), true),
      (e: Error) => (toast(errText(e)), false),
    );
  return { tasks, timers, plans, watches, act, change };
}

/** @returns "in 3 h" / "3 h ago" in the interface language. */
function relative(due: number): string {
  const { n, unit, late } = relativeParts(due, Date.now());
  const u = unit === "min" ? L("דק'", "min") : unit === "h" ? L("שעות", "h") : L("ימים", "d");
  return late ? L(`לפני ${n} ${u}`, `${n} ${u} ago`) : L(`בעוד ${n} ${u}`, `in ${n} ${u}`);
}

/**
 * The small "change time" editor under a row: a date and time for a one-time item, or the repeat rule (every day /
 * weekdays / one weekday at HH:MM, or every N hours) for a repeating task. Saves through the server, whose message
 * says what is wrong (a time in the past, an hour outside 1 to 168).
 */
function ChangeTime({ row, onSave, onClose }: { row: ScheduledRow; onSave: (body: TimeBody) => Promise<boolean>; onClose: () => void }) {
  const rule = row.repeats && row.when ? parseRepeat(row.when) : undefined;
  const [parts, setParts] = useState<RepeatParts>(rule ?? { kind: "daily", time: "09:00", day: "mon", hours: 6 });
  const [at, setAt] = useState(toLocalInput(row.afterFree ? Date.now() + 3_600_000 : Math.max(row.due, Date.now() + 3_600_000)));
  // A plan step may also start "when the game / heavy app closes" instead of at a time.
  const [afterFree, setAfterFree] = useState(!!row.afterFree);
  const [err, setErr] = useState<string>();
  const save = async () => {
    let body: TimeBody;
    if (row.source === "plan" && afterFree) body = { afterFree: true };
    else if (row.repeats) {
      const b = buildRepeat(parts);
      if ("error" in b) return setErr(b.error === "hours" ? L("שעות: מספר שלם בין 1 ל-168", "Hours: a whole number from 1 to 168") : L("בחר שעה", "Pick a time"));
      body = { when: b.when };
    } else {
      const b = fromLocalInput(at, Date.now());
      if ("error" in b) return setErr(b.error === "past" ? L("הזמן חייב להיות לפחות 30 שניות קדימה", "The time must be at least 30 seconds ahead") : L("בחר תאריך ושעה", "Pick a date and time"));
      body = { at: b.at };
    }
    setErr(undefined);
    if (await onSave(body)) onClose();
  };
  const set = (p: Partial<RepeatParts>) => setParts({ ...parts, ...p });
  const dayName = (d: string) => (getLocale() === "he" ? DAYS_HE[d] : d.replace(/^./, (c) => c.toUpperCase()));
  return (
    <div className="scheduled-edit" role="group" aria-label={L("שינוי זמן", "Change time")}>
      {row.repeats ? (
        <>
          <Select className="ksel-field" value={parts.kind} onChange={(e) => set({ kind: e.target.value as RepeatKind })} aria-label={L("חזרה", "Repeat")}>
            <option value="daily">{L("כל יום", "Every day")}</option>
            <option value="weekdays">{L("ימי חול", "Weekdays")}</option>
            <option value="weekly">{L("פעם בשבוע", "Once a week")}</option>
            <option value="every">{L("כל N שעות", "Every N hours")}</option>
          </Select>
          {parts.kind === "weekly" && (
            <Select className="ksel-field" value={parts.day} onChange={(e) => set({ day: e.target.value })} aria-label={L("יום", "Day")}>
              {WEEK_DAYS.map((d) => <option key={d} value={d}>{dayName(d)}</option>)}
            </Select>
          )}
          {parts.kind === "every" ? (
            <label className="small">{L("כל", "Every")} <input type="number" min={1} max={168} value={parts.hours} onChange={(e) => set({ hours: Number(e.target.value) })} /> {L("שעות", "hours")}</label>
          ) : (
            <input type="time" value={parts.time} onChange={(e) => set({ time: e.target.value })} aria-label={L("שעה", "Time")} />
          )}
        </>
      ) : (
        <>
          {row.source === "plan" && (
            <Select className="ksel-field" value={afterFree ? "free" : "at"} onChange={(e) => setAfterFree(e.target.value === "free")} aria-label={L("מתי", "When")}>
              <option value="free">{L("כשהמשחק או התוכנה ייסגרו", "When the game or app closes")}</option>
              <option value="at">{L("בזמן מסוים", "At a time")}</option>
            </Select>
          )}
          {!(row.source === "plan" && afterFree) && <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} aria-label={L("תאריך ושעה", "Date and time")} />}
        </>
      )}
      <Button type="button" variant="primary" onClick={() => void save()}>{L("שמירה", "Save")}</Button>
      <Button type="button" onClick={onClose}>{L("ביטול", "Cancel")}</Button>
      {err && <span className="small scheduled-err" role="alert">{err}</span>}
    </div>
  );
}

/**
 * Settings › Scheduled and the page in the chat: everything that waits for its time in one list, soonest first
 * (repeating chat tasks and one-shot chat timers), with filter chips (all / repeating / one-time / paused). Each row
 * shows what it does, its chat, the next run (relative and exact), the repeat rule in words and its state, and has
 * Run now (tasks), Pause / Resume (tasks), Change time and Cancel (asks first). The buttons wrap under the name on a
 * 390 px phone; remote uses the same routes.
 */
export function ScheduledSection() {
  const { tasks, timers, plans, watches, act, change } = useScheduledAll();
  const [filter, setFilter] = useState<ScheduledFilter>("all");
  const [sure, setSure] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const rows = tasks && timers ? mergeScheduled(tasks, timers, filter, plans, watches) : undefined;
  const counts = tasks && timers ? filterCounts(tasks, timers, plans, watches) : undefined;
  const CHIPS: Array<[ScheduledFilter, string]> = [["all", L("הכול", "All")], ["repeating", L("חוזרות", "Repeating")], ["once", L("חד-פעמיות", "One-time")], ["paused", L("מושהות", "Paused")]];
  return (
    <Card as="section" variant="card" className="scheduled-page">
      <h3>{L("מתוזמן", "Scheduled")}</h3>
      <p className="muted small">{L("כל מה שמחכה לזמן שלו: משימות חוזרות (\"כל בוקר…\") וטיימרים חד-פעמיים מהצ'אט. אפשר לשנות שעה, להשהות, להריץ עכשיו או לבטל בלי לכתוב בצ'אט. אם המחשב היה כבוי הן רצות פעם אחת כשהוא עולה.", "Everything waiting for its time: repeating tasks (\"every morning…\") and one-time timers from a chat. Change the time, pause, run now or cancel without writing in the chat. If the computer was off they run once when it starts.")}</p>
      <div className="scheduled-chips" role="group" aria-label={L("סינון", "Filter")}>
        {CHIPS.map(([id, label]) => (
          <button key={id} type="button" className="scheduled-chip" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}{counts ? ` ${counts[id]}` : ""}</button>
        ))}
      </div>
      {rows && !rows.length && <p className="muted">{filter === "all" ? L("אין כלום מתוזמן. בקש מצ'אט: \"כל בוקר ב-8:30 סכם לי את החדשות\".", "Nothing scheduled. Ask a chat: \"every morning at 8:30 summarise the news\".") : L("אין כאן כלום.", "Nothing here.")}</p>}
      {rows?.map((x) => (
        <div key={x.key} className="scheduled-row" data-paused={x.paused ? "1" : undefined}>
          <div className="scheduled-main">
            <b dir="auto">{x.title}</b>
            <span className="muted small" dir="auto"> · {x.source === "plan" ? L("שלב בתוכנית", "plan step") : x.checkback ? L("חזרה לבדוק", "check-back") : x.repeats ? <bdi>{describeWhen(x.when ?? "")}</bdi> : L("חד-פעמי", "one time")}{x.newChat ? ` · ${L("צ'אט חדש בכל פעם", "new chat each time")}` : ""}</span>
            <div className="small muted" dir="auto">
              {x.source === "watch" ? <a href="#/travel">{L("מעקב מחיר · טיולים", "Price tracking · Travel")}</a> : <a href={`#/c/${x.convId}`}>{x.convTitle || L("צ'אט", "Chat")}</a>}
              {" · "}
              {x.paused ? L("מושהה", "paused") : x.afterFree ? L("כשהמשחק או התוכנה הכבדה ייסגרו", "when the game or heavy app closes") : <>{L("הבא", "next")}: <bdi>{relative(x.due)}</bdi> (<bdi>{stamp(x.due)}</bdi>)</>}
              {(x.source === "task" || (x.source === "watch" && x.lastResult)) && <>{" · "}{L("אחרון", "last")}: {x.source === "watch" ? <bdi>{x.lastResult}</bdi> : resultText(x.lastResult)}{x.lastRun ? <> (<bdi>{stamp(x.lastRun)}</bdi>)</> : ""}</>}
            </div>
          </div>
          <div className="scheduled-actions">
            {(x.source === "task" || x.source === "watch") && <Button type="button" onClick={() => act(x, x.paused ? "resume" : "pause")}>{x.paused ? L("המשך", "Resume") : L("השהיה", "Pause")}</Button>}
            {(x.source === "task" || x.source === "watch") && <Button type="button" onClick={() => act(x, "run")}>{L("הרץ עכשיו", "Run now")}</Button>}
            <Button type="button" aria-expanded={editing === x.key} onClick={() => setEditing(editing === x.key ? undefined : x.key)}>{L("שינוי זמן", "Change time")}</Button>
            <Button type="button" className="danger" onClick={() => (sure === x.key ? (setSure(undefined), act(x, "delete")) : setSure(x.key))}>
              {sure === x.key ? L("בטוח? ביטול", "Sure? Cancel it") : L("ביטול", "Cancel")}
            </Button>
          </div>
          {editing === x.key && <ChangeTime row={x} onSave={(b) => change(x, b)} onClose={() => setEditing(undefined)} />}
        </div>
      ))}
    </Card>
  );
}

/** One past run of a scheduled task as the computer lists it. */
interface ScheduledRunItem {
  id: string;
  taskId: string;
  name: string;
  convId: string;
  convTitle: string;
  at: number;
  late?: boolean;
  status: "running" | "ok" | "failed";
  excerpt?: string;
}

/**
 * Past runs: when, the task, how it went, a short excerpt of the answer and a link to the chat it ran in. Newest
 * first; kept fresh like the upcoming list.
 */
export function ScheduledRuns() {
  const [runs, setRuns] = useState<ScheduledRunItem[] | undefined>();
  useEffect(() => {
    const load = () => void api<{ runs: ScheduledRunItem[] }>("/api/scheduled/runs").then((r) => setRuns(r.runs), () => undefined);
    const tick = () => !document.hidden && load();
    load();
    const t = window.setInterval(tick, 30_000);
    addEventListener("focus", tick);
    return () => (window.clearInterval(t), removeEventListener("focus", tick));
  }, []);
  return (
    <Card as="section" variant="card" className="scheduled-page">
      <h3>{L("ריצות קודמות", "Past runs")}</h3>
      {runs && !runs.length && <p className="muted">{L("עוד לא רצה אף משימה מתוזמנת.", "No scheduled task has run yet.")}</p>}
      {runs?.map((r) => (
        <div key={r.id} className="scheduled-run" data-failed={r.status === "failed" ? "1" : undefined}>
          <div dir="auto">
            <b>{r.name}</b>
            <span className="muted small"> · {stamp(r.at)} · {r.status === "running" ? L("רץ עכשיו", "running") : r.status === "failed" ? L("נכשל", "failed") : r.late ? L("רץ באיחור", "ran late") : L("הצליח", "ran")}</span>
          </div>
          {r.excerpt && <div className="small scheduled-excerpt" dir="auto">{r.excerpt}</div>}
          <a className="small" href={`#/c/${r.convId}`}>{r.convTitle || L("פתיחת הצ'אט", "Open the chat")}</a>
        </div>
      ))}
    </Card>
  );
}

/** The Scheduled page (#/scheduled, also inside the chat): the unified list (Change time / Pause / Run now / Cancel), then the past runs. */
export function ScheduledPage() {
  return (
    <div className="page stack">
      <h1>{L("משימות מתוזמנות", "Scheduled tasks")}</h1>
      <ScheduledSection />
      <ScheduledRuns />
    </div>
  );
}
