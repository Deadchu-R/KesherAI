/**
 * The Home's "Today" block (PersonalHome): the schedule of the day from the lists the app already keeps (scheduled tasks,
 * reminders, planned steps, price trackings, study plan steps). It only reads; nothing needs a model.
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { startPolling } from "./poll";
import { getLocale } from "./i18n";
import { mergeScheduled, type PlanItem, type TaskItem, type TimerItem, type WatchItem } from "./chat/scheduled-merge";
import { todaySchedule, withFree, type CalendarEvent, type StudyPlanItem, type TodayRow } from "./home-today";
import { L } from "./pages/InboxBell";
import { Card, SectionHeading } from "./ui/Look";

interface Sources { tasks: TaskItem[]; timers: TimerItem[]; plans: PlanItem[]; watches: WatchItem[]; study: StudyPlanItem[] }

/** @returns Today's rows, the next one after today and whether a calendar is connected; null until the first answer. */
export function useToday(): (ReturnType<typeof todaySchedule> & { calendar: boolean }) | null {
  const [data, setData] = useState<Sources | null>(null);
  const [cal, setCal] = useState<{ connected: boolean; events: CalendarEvent[] }>({ connected: true, events: [] });
  // Google is asked less often than this computer's own lists.
  useEffect(() => {
    let alive = true;
    const stop = startPolling(async () => {
      const r = await api<{ connected?: boolean; events?: CalendarEvent[] }>("/api/google/events").catch(() => undefined);
      if (alive && r?.events) setCal({ connected: !!r.connected, events: r.events });
    }, 300_000, { whenHidden: "pause" });
    return () => {
      alive = false;
      stop();
    };
  }, []);
  useEffect(() => {
    let alive = true;
    // A source this computer does not have (an older one, or closed to the phone) is an empty list.
    const list = <T,>(path: string, key: string) => api<Record<string, T[]>>(path).then((r) => r?.[key] ?? [], () => [] as T[]);
    const stop = startPolling(async () => {
      const [tasks, timers, plans, watches, study] = await Promise.all([
        list<TaskItem>("/api/scheduled", "scheduled"),
        list<TimerItem>("/api/timers", "timers"),
        list<PlanItem>("/api/gate/scheduled", "items"),
        list<WatchItem>("/api/travel/scheduled", "items"),
        list<StudyPlanItem>("/api/study/plans", "plans"),
      ]);
      if (alive) setData({ tasks, timers, plans, watches, study });
    }, 30_000, { whenHidden: "pause" });
    return () => {
      alive = false;
      stop();
    };
  }, []);
  return data && { ...todaySchedule(mergeScheduled(data.tasks, data.timers, "all", data.plans, data.watches), data.study, Date.now(), cal.events), calendar: cal.connected };
}

const KINDS: Record<TodayRow["kind"], [string, string]> = {
  scheduled: ["מתוזמן", "Scheduled"],
  reminder: ["תזכורת", "Reminder"],
  plan: ["תוכנית", "Plan"],
  watch: ["מעקב מחיר", "Price watch"],
  study: ["לימודים", "Study"],
  event: ["ביומן", "Event"],
  free: ["זמן פנוי", "Free"],
};

const locale = () => (getLocale() === "he" ? "he-IL" : "en-GB");
const hour = (at: number) => new Date(at).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });

/** The start column: the hour, a study step its length, else "when free". */
function when(r: TodayRow): string {
  if (r.at !== undefined) return hour(r.at);
  if (r.allDay) return L("כל היום", "All day");
  return r.minutes ? L(`${r.minutes} דק׳`, `${r.minutes} min`) : L("כשפנוי", "When free");
}

function Row({ row, time }: { row: TodayRow; time: string }) {
  return (
    <a className="hm-row hm-event" href={row.href} {...(row.href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}>
      <span className="hm-time">{time}</span>
      <span className="hm-grow" dir="auto">{row.title}</span>
      <span className="pill">{L(...KINDS[row.kind])}</span>
    </a>
  );
}

const freeWords = (minutes: number) => {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  const length = h ? L(`${h} שע׳${m ? ` ${m} דק׳` : ""}`, `${h} h${m ? ` ${m} min` : ""}`) : L(`${m} דק׳`, `${m} min`);
  return L(`זמן פנוי: ${length}`, `Free: ${length}`);
};
const hourOr = (r: TodayRow) => when(r.kind === "free" ? { ...r, minutes: undefined } : r);

/** The block: today's rows, or one line saying the day is free and what comes next. */
export function HomeToday({ schedule }: { schedule: ReturnType<typeof useToday> }) {
  if (!schedule) return null;
  const { today, next } = schedule;
  return (
    <>
      <SectionHeading>{L("היום", "Today")}{today.length ? ` · ${today.length}` : ""}</SectionHeading>
      <Card className="hm-today">
        {withFree(today.slice(0, 8), Date.now()).map((r) => <Row key={r.key} row={r.kind === "free" ? { ...r, title: freeWords(r.minutes!) } : r} time={hourOr(r)} />)}
        {today.length > 8 && <a className="hm-muted" href="#/scheduled">{L(`עוד ${today.length - 8}`, `${today.length - 8} more`)}</a>}
        {!today.length && <p className="hm-muted">{L("אין שום דבר בלוח הזמנים להיום.", "Nothing on the schedule today.")}</p>}
        {!schedule.calendar && <a className="hm-muted" href="#/settings">{L("אין יומן מחובר. חיבור יומן", "No calendar connected. Connect a calendar")}</a>}
        {!today.length && next && <Row row={next} time={new Date(next.at!).toLocaleDateString(locale(), { weekday: "short" }) + " " + hour(next.at!)} />}
      </Card>
    </>
  );
}
