import { getLocale } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** What `GET /api/light-jobs` answers (packages/core light-jobs-tools.ts `LightJobsView`). */
export interface LightJobs {
  title: boolean;
  tags: boolean;
  query: boolean;
  perHour: number;
  used: number;
  lastSkip?: "off" | "no-model" | "game" | "ceiling";
}

/** A change sent to `PUT /api/light-jobs`. */
export type LightJobsChange = Partial<Pick<LightJobs, "title" | "tags" | "query" | "perHour">>;

/** Hourly limits offered (the saved value is added when it is not one of them). Same limits as the server: 1 to 600. */
export const LIGHT_LIMITS = [10, 30, 60, 120];

/** Why the last job did not run, in words. */
function skipNote(why: LightJobs["lastSkip"]): string | undefined {
  if (why === "no-model") return L("אין מודל קטן מוגדר: בחרו מודל מקצר למעלה, או טענו מודל ליד הראשי.", "No small model is set up: choose a shortening model above, or load a model beside the main one.");
  if (why === "game") return L("משחק רץ במחשב, אז לא נטען מודל. זה ימשיך אחרי המשחק.", "A game is running on the PC, so no model was loaded. It goes on after the game.");
  if (why === "ceiling") return L("הגעתם למגבלה השעתית. העבודה תמשיך בשעה הבאה.", "The hourly limit was reached. It goes on in the next hour.");
  return undefined;
}

/**
 * Settings › Model team › light jobs: three switches for the small local model (a better chat title, topic tags for a
 * saved chat, a long knowledge question rewritten as a short search query), each off by default, and one hourly limit.
 * The model is loaded only for the call and never while a game runs. The same row is the chat card and panel; a change
 * is one `PUT /api/light-jobs`, so it works from the phone and in remote too.
 *
 * @param p.value - The light jobs now.
 * @param p.save - Sends a change.
 */
export function LightJobsRow(p: { value: LightJobs; save: (change: LightJobsChange) => void }) {
  const v = p.value;
  const note = skipNote(v.lastSkip);
  const box = (key: "title" | "tags" | "query", icon: string, he: string, en: string) => (
    <label className="row" style={{ minWidth: 0 }}>
      <input type="checkbox" checked={v[key]} onChange={(e) => p.save({ [key]: e.target.checked })} />
      <span className="grow" dir="auto" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{icon} {L(he, en)}</span>
    </label>
  );
  return (
    <div className="light-jobs stack" style={{ minWidth: 0 }}>
      {box("title", "🏷️", "כותרת טובה יותר לצ'אט חדש", "A better title for a new chat")}
      {box("tags", "🔖", "תגיות נושא לצ'אטים שנשמרים (נמצאות בחיפוש)", "Topic tags for saved chats (found by search)")}
      {box("query", "🔎", "לנסח שאלה ארוכה כחיפוש קצר במאגרי הידע", "Rewrite a long question as a short knowledge search")}
      <div className="row wrap small" style={{ minWidth: 0 }}>
        <span className="grow" dir="auto">{L("מקסימום קריאות בשעה", "Most calls an hour")}</span>
        <select aria-label={L("מקסימום קריאות בשעה", "Most calls an hour")} value={v.perHour} onChange={(e) => p.save({ perHour: Number(e.target.value) })}>
          {[...new Set([...LIGHT_LIMITS, v.perHour])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <span className="muted" dir="auto">{L(`${v.used} בשעה האחרונה`, `${v.used} in the last hour`)}</span>
      </div>
      <p className="muted small" dir="auto" style={{ overflowWrap: "anywhere" }}>{L(
        "עבודות קטנות למודל המקצר (או למודל שטעון ליד הראשי): הוא נטען רק לקריאה ונסגר אחריה, ולא נטען בזמן משחק. בלי מודל לא משתנה כלום: הכותרת מהשורה הראשונה והחיפוש כמו שנכתב.",
        "Small jobs for the shortening model (or the model loaded beside the main one): it loads only for the call and closes after it, and never while a game runs. With no model nothing changes: the title is the first line and the search is as typed.",
      )}</p>
      {note && <p className="small warn" dir="auto" style={{ overflowWrap: "anywhere" }}>{note}</p>}
    </div>
  );
}
