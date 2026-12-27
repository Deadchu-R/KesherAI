import { localDayOf, STUCK_DEFAULT_MINUTES, stuckMinutes, type StuckStopSettings } from "@kesher/shared";
import { getLocale } from "../i18n";
import { SwitchRow } from "../ui/Rows";
import { StuckStopRecent } from "./StuckStopRecent";
import { Select } from "../ui/Select";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** The minutes offered (the saved value is added when it is not one of them). */
const MINUTES = [5, 10, 15, 20, 30, 60];

/**
 * Settings › Task inbox › Autonomous work hours › "Stop what is stuck" (stuck-stop.ts): a run (task or unattended chat)
 * with no progress for X minutes is stopped by itself, goes back to the queue once and the second time is marked
 * failed for review. Never while it waits for the owner's approval, a model load or an engine job. Works from the
 * phone and in remote (the settings go through the PC's own API).
 *
 * @param p.value - `taskInbox.stuckStop` (missing = on, 15 minutes).
 * @param p.save - Sends a change (`{ stuckStop: { enabled?, minutes?, today? } }`).
 */
export function StuckStopRow(p: { value?: StuckStopSettings; save: (body: { stuckStop: { enabled?: boolean; minutes?: number; today?: boolean } }) => void }) {
  const on = p.value?.enabled !== false;
  const minutes = stuckMinutes(p.value);
  const today = p.value?.ownerDay === localDayOf(Date.now());
  return (
    <div className="stuck-stop" style={{ minWidth: 0 }}>
      <SwitchRow
        checked={on}
        defaultChecked
        onChange={(v) => p.save({ stuckStop: { enabled: v } })}
        label={L("לעצור לבד משימה או צ׳אט שנתקעו", "Stop a stuck task or chat by itself")}
        hint={L(
          "רק במצב אוטונומי, בשעות העבודה האוטונומית. לא עוצר ריצה שמחכה לאישור שלך, לטעינת מודל או לעבודת מנוע ארוכה, לא סופר זמן שמשחק רץ, וצ׳אט שאתה עובד בו אף פעם לא נחשב תקוע. משימה: פעם ראשונה חוזרת לתור, פעם שנייה מסומנת ככשלון לבדיקה. צ׳אט: \"המשך את מה שרץ\" מחזיר אותו.",
          "Only in autonomous mode, inside the autonomous hours. Never stops a run waiting for your approval, a model load or a long engine job, never counts the time a game runs, and a chat you are working in is never stuck. A task goes back to the queue the first time and is marked failed for review the second. A chat comes back with \"Continue what was running\".",
        )}
      />
      {on && (
        <>
          <div className="row wrap small">
            <span className="grow">{L("אחרי כמה דקות בלי התקדמות", "After how many minutes without progress")}</span>
            <Select className="ksel-field" aria-label={L("דקות בלי התקדמות", "Minutes without progress")} value={minutes} onChange={(e) => p.save({ stuckStop: { minutes: Number(e.target.value) } })}>
              {[...new Set([...MINUTES, minutes])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} {L("דק׳", "min")}{n === STUCK_DEFAULT_MINUTES ? L(" (ברירת מחדל)", " (default)") : ""}</option>)}
            </Select>
          </div>
          <SwitchRow checked={today} defaultChecked={false} onChange={(v) => p.save({ stuckStop: { today: v } })} label={L("גם מחוץ לשעות, להיום בלבד", "Also outside the hours, for today only")} hint={L("נכבה לבד בחצות.", "Turns itself off at midnight.")} />
        </>
      )}
      <StuckStopRecent />
    </div>
  );
}
