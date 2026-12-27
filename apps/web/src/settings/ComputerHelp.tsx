/**
 * "After a Windows update" (Roee 9.12: a restart for an update left the PC at the sign-in screen all night, so the
 * night's work did not run). One plain help card in Settings › Computer, on the phone (same page over remote) and in
 * the chat (`computer_help_status` → the `computer-help` surface). It shows when the PC was down lately and why (from
 * `GET /api/computer/downtime`) and explains, in words only, how the owner lets Windows finish the update and sign in
 * by itself. KesherAI never stores or types a Windows password and never changes these Windows settings; every step is
 * the owner's own, so the card has no button that touches Windows.
 */
import { downtimeText, type DowntimeRecord } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { Card } from "../ui/Look";

/** What `GET /api/computer/downtime` answers. */
interface Downtime {
  latest: DowntimeRecord | null;
  recent: DowntimeRecord[];
  helpful: boolean;
  platform: string;
}

const read = () => api<Downtime>("/api/computer/downtime");

/** The title, the same everywhere. */
const title = () => L("אחרי עדכון של Windows", "After a Windows update");

/** The line about the newest downtime, or the calm "nothing lately". */
const lastLine = (d: Downtime) => (d.latest ? downtimeText(d.latest, Date.now(), getLocale() === "he") : L("המחשב לא היה למטה לאחרונה.", "The PC was not down lately."));

/**
 * The explanation and the owner's options, as plain steps (shared by the Settings section and the chat panel).
 *
 * @param props - `windows`: false on another system (the Windows steps are then only a note).
 */
export function ComputerHelpSteps({ windows }: { windows: boolean }) {
  return (
    <div className="stack small computer-help-steps">
      <p dir="auto">{L("אחרי עדכון Windows המחשב מופעל מחדש. אם צריך להיכנס לחשבון, הוא מחכה במסך הכניסה ו-KesherAI לא מתחיל עד שנכנסים, ואז העבודה של הלילה לא רצה.", "After a Windows update the PC restarts. If it needs a sign-in, it waits at the sign-in screen and KesherAI does not start until someone signs in, so the night's work does not run.")}</p>
      {!windows && <p dir="auto" className="muted">{L("זה מחשב שאינו Windows: הצעדים למטה הם ל-Windows בלבד.", "This is not a Windows PC: the steps below are for Windows only.")}</p>}
      <div className="stack computer-help-option">
        <b dir="auto">{L("מומלץ: שיגמור את העדכון בעצמו", "Best: let it finish the update by itself")}</b>
        <span dir="auto">{L("הגדרות Windows › חשבונות › אפשרויות כניסה › להפעיל את \"השתמש בפרטי הכניסה שלי כדי לסיים אוטומטית את הגדרת ההתקן אחרי עדכון\".", "Windows Settings › Accounts › Sign-in options › turn on \"Use my sign-in info to automatically finish setting up my device after an update\".")}</span>
        <span dir="auto" className="muted">{L("Windows נכנס רק כדי לסיים את העדכון ונועל את המסך. בדוק אחרי העדכון הבא ש-KesherAI חזר לבד.", "Windows signs in only to finish the update and locks the screen. After the next update, check that KesherAI came back by itself.")}</span>
      </div>
      <div className="stack computer-help-option">
        <b dir="auto">{L("אם זה לא מספיק: כניסה אוטומטית (ההחלטה שלך)", "If that is not enough: automatic sign-in (your choice)")}</b>
        <span dir="auto">{L("אפשר להגדיר ל-Windows להיכנס לבד (netplwiz). זה פחות בטוח: מי שמדליק את המחשב נכנס. מתאים רק למחשב בבית.", "You can make Windows sign in on its own (netplwiz). It is less safe: anyone who turns the PC on gets in. Only for a PC at home.")}</span>
      </div>
      <div className="stack computer-help-option">
        <b dir="auto">{L("ועוד", "Also")}</b>
        <span dir="auto">{L("Windows Update › אפשרויות מתקדמות › שעות פעילות: קבע את הלילה כשעות שבהן אין הפעלה מחדש.", "Windows Update › Advanced options › Active hours: set the night as hours with no restart.")}</span>
      </div>
      <p dir="auto" className="muted">{L("KesherAI לא שומר ולא מקליד סיסמת Windows, ולא משנה את ההגדרות האלה בעצמו. כל הצעדים הם שלך.", "KesherAI never stores or types a Windows password and never changes these settings itself. Every step is yours.")}</p>
    </div>
  );
}

/** The body: the last downtime line, then the steps. */
function Body({ d }: { d: Downtime }) {
  return (
    <>
      <p className={`small ${d.helpful ? "warn" : "muted"}`} dir="auto">{lastLine(d)}</p>
      <ComputerHelpSteps windows={d.platform === "win32"} />
    </>
  );
}

/** Settings › Computer: the section (the phone shows the same page over remote). */
export function ComputerHelpSection() {
  const { data } = useLive(read, 0);
  if (!data) return null;
  return (
    <Card as="section" variant="card" className="stack computer-help status-lines" id="computer-help">
      <h2>🪟 {title()}</h2>
      <Body d={data} />
    </Card>
  );
}

/**
 * The chat's card: the last downtime line, and Open for the steps.
 *
 * @param props - `item`: the item the tool made.
 */
export function ComputerHelpCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  return (
    <StatusCard item={item} icon="🪟" title={title()} state={state} error={error} retry={reload} empty="" {...(data?.helpful ? { stateWord: L("המחשב חיכה בכניסה", "Waited at sign-in"), tone: "warn" as const } : {})}>
      {data && <div className="stack small status-lines"><span dir="auto">{lastLine(data)}</span></div>}
    </StatusCard>
  );
}

/**
 * The side panel: the last downtime line and the steps.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function ComputerHelpPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  return (
    <StatusPanel icon="🪟" title={title()} full={full} onFull={onFull} className="computer-help-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : <Body d={data} />}
    </StatusPanel>
  );
}
