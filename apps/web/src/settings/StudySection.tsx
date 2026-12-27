import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { muteStudySounds, studySoundsMuted } from "../celebrate";
import { StudentPackCard } from "./StudentPackCard";
import { GOAL_KINDS, type GoalKind, type StudyGoal } from "@kesher/shared";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
type RecordingSettings = { keep: boolean; deleteAfter: "never" | "30" | "90" | "semester"; asked?: boolean };

/** What each goal kind is called, and the amounts offered. */
export const GOAL_NAMES: Record<GoalKind, [string, string, number[]]> = {
  minutes: ["דקות ריכוז", "Focus minutes", [10, 20, 30, 45, 60, 90]],
  cards: ["כרטיסיות", "Cards", [10, 20, 40, 80]],
  lectures: ["הרצאות חדשות", "New lectures", [1, 2, 3]],
  videos: ["סרטונים שנצפו עד הסוף", "Videos watched to the end", [1, 2, 3]],
  quizzes: ["בחנים", "Quizzes", [1, 2, 3]],
  summaries: ["סיכומים", "Summaries", [1, 2, 3]],
};

/** Settings → Study → Daily goal (design DailyGoal): off by default; targets, a reminder, and the phone. */
function GoalSettings() {
  const [g, setG] = useState<StudyGoal | null>(null);
  useEffect(() => void api<StudyGoal>("/api/study/goal").then(setG, () => undefined), []);
  const save = (change: Partial<StudyGoal>) => void api<StudyGoal>("/api/study/goal", { method: "PUT", body: change }).then(setG, (e: Error) => toast(e.message));
  if (!g) return null;
  return (
    <Card as="section" variant="card" className="study-goal-settings">
      <h2>🎯 {L("יעד יומי", "Daily goal")}</h2>
      <Switch checked={g.on} onChange={(on) => save({ on })} label={L("להפעיל יעד יומי (עם ספירת ימים רצופים שעמדת בו)", "Turn on a daily goal (counting the days in a row you reach it)")} />
      {g.on && (
        <>
          {GOAL_KINDS.map((k) => (
            <div key={k} className="goal-row">
              <span>{L(GOAL_NAMES[k][0], GOAL_NAMES[k][1])}</span>
              <div className="goal-opts" role="radiogroup" aria-label={L(GOAL_NAMES[k][0], GOAL_NAMES[k][1])}>
                {[0, ...GOAL_NAMES[k][2]].map((v) => (
                  <Button type="button" key={v} role="radio" aria-checked={(g.targets[k] ?? 0) === v} className={(g.targets[k] ?? 0) === v ? "on" : ""} onClick={() => save({ targets: { [k]: v } })}>{v || L("לא", "Off")}</Button>
                ))}
              </div>
            </div>
          ))}
          <div className="goal-row">
            <span>{L("תזכורת", "Reminder")}</span>
            <Switch checked={!!g.remind} onChange={(on) => save({ remind: on ? "20:30" : "" })} showState={false} label={L("כן, בשעה", "Yes, at")} />
            {g.remind && <input type="time" value={g.remind} onChange={(e) => e.target.value && save({ remind: e.target.value })} aria-label={L("שעת התזכורת", "Reminder time")} />}
          </div>
          {g.remind && <Switch checked={!!g.phone} onChange={(on) => save({ phone: on })} label={L("לשלוח את התזכורת גם לטלפון", "Send the reminder to the phone too")} />}
          <p className="muted small">{L("התזכורת מגיעה רק בימים שעוד לא הגעת ליעד, ואומרת כמה נשאר ומה הדבר הבא ללמוד. יום נחשב כשכל החלקים של היעד הושלמו.", "The reminder comes only on days you have not reached the goal yet, and says how much is left and what to study next. A day counts when every part of the goal is done.")}</p>
        </>
      )}
    </Card>
  );
}

/** Settings → Study → View: simple mode (design StudySimple). */
function ViewSettings() {
  const [p, setP] = useState<{ simple: boolean; welcomed: boolean; easyRead: boolean; path: boolean; readFont?: boolean } | null>(null);
  useEffect(() => void api<{ simple: boolean; welcomed: boolean; easyRead: boolean; path: boolean; readFont?: boolean }>("/api/study/prefs").then(setP, () => undefined), []);
  if (!p) return null;
  const set = (body: Partial<typeof p>) => void api<typeof p>("/api/study/prefs", { method: "PUT", body }).then(setP, (er: Error) => toast(er.message));
  return (
    <Card as="section" variant="card">
      <h2>🧹 {L("תצוגה", "View")}</h2>
      <label className="study-check"><input type="checkbox" defaultChecked={!studySoundsMuted()} onChange={(e) => muteStudySounds(!e.target.checked)} /> {L("צלילי הצלחה עדינים (במכשיר הזה)", "Soft success sounds (on this device)")}</label>
      <Switch checked={p.path} onChange={(on) => set({ path: on })} label={<>🗺 {L("הקורס כמסלול של שלבים (כמו Duolingo) בדף ההרצאות", "The course as a path of steps (like Duolingo) on the lectures page")}</>} />
      <Switch checked={p.easyRead} onChange={(on) => set({ easyRead: on })} label={L("קריאה נוחה: טקסט גדול ומרווח יותר בלימודים", "Easy reading: larger, more spaced text in Study")} />
      <Switch checked={!!p.readFont} onChange={(on) => set({ readFont: on })} label={L("גופן קריא לדיסלקציה: אותיות פשוטות ורווחים גדולים בין אותיות ומילים", "A reading font for dyslexia: plain letters and wider spacing between letters and words")} />
      <Switch checked={p.simple} onChange={(on) => set({ simple: on })} label={L("תצוגה פשוטה: רק הכלים של כל יום, השאר תחת \"עוד כלים\"", "Simple view: only the everyday tools, the rest under \"More tools\"")} />
    </Card>
  );
}

/** Settings → Study: the daily goal; keep lecture recordings, and when to delete them. */
export function StudySection() {
  const [s, setS] = useState<RecordingSettings | null>(null);
  useEffect(() => void api<RecordingSettings>("/api/study/recordings").then(setS, () => undefined), []);
  const save = (change: Partial<RecordingSettings>) => void api<RecordingSettings>("/api/study/recordings", { method: "PUT", body: { ...change, asked: true } }).then(setS, (e: Error) => toast(e.message));
  if (!s) return <><ViewSettings /><GoalSettings /><StudentPackCard /></>;
  return (
    <>
    <ViewSettings />
    <GoalSettings />
    <Card as="section" variant="card">
      <h2>{L("הקלטות הרצאה", "Lecture recordings")}</h2>
      <Switch checked={s.keep} onChange={(on) => save({ keep: on })} label={L("לשמור את ההקלטה של הרצאות חדשות (לנגן מכל דקה בתמלול)", "Keep the recording of new lectures (play from any minute in the transcript)")} />
      <label className="field">
        <span>{L("מחיקה אוטומטית", "Delete automatically")}</span>
        <Select className="ksel-field" value={s.deleteAfter} onChange={(e) => save({ deleteAfter: e.target.value as RecordingSettings["deleteAfter"] })}>
          <option value="never">{L("אף פעם", "Never")}</option>
          <option value="30">{L("אחרי 30 יום", "After 30 days")}</option>
          <option value="90">{L("אחרי 90 יום", "After 90 days")}</option>
          <option value="semester">{L("אחרי סוף הסמסטר", "After the semester ends")}</option>
        </Select>
      </label>
      <p className="muted small">{L("סוף הסמסטר לכל קורס: התאריך שכתבת בקורס, אחרת המבחן האחרון בסילבוס, אחרת תאריך המבחן. ההקלטות נשמרות במחשב; מהטלפון הן עוברות למחשב בסנכרון.", "Each course's semester end: the date you wrote on the course, else its syllabus's last exam, else its exam date. Recordings are kept on the computer; from the phone they move there on sync.")}</p>
    </Card>
    <StudentPackCard />
    </>
  );
}
