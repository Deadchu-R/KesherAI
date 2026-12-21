/**
 * Design preview for task 16 (animated icons and line-art). Not in the sidebar and not used by any
 * page yet: it exists so the design boards (tools/design/scenarios/motion-art.json) can shoot the set
 * at 1280 and 390 px. `#/motion-preview?board=icons|empty|loading|explainer` shows one part; no query shows all.
 */
import { getLocale, he$ } from "../i18n";
import { EmptyArt, ExplainerArt, LINE_ICONS, LineIcon, LoadingArt, type LineIconName } from "../motion/line-art";
import "../motion/motion-art.css";
import "./motion-preview.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

const BOARDS = ["icons", "empty", "loading", "explainer"] as const;
type Board = (typeof BOARDS)[number];

/** The part named in `?board=`, or null for all of them. */
export function previewBoard(hash: string): Board | null {
  const b = new URLSearchParams(hash.split("?")[1] ?? "").get("board");
  return (BOARDS as readonly string[]).includes(b ?? "") ? (b as Board) : null;
}

const ICON_NAMES: Record<LineIconName, [string, string]> = {
  chat: ["צ'אט", "Chat"], search: ["חיפוש", "Search"], folder: ["תיקייה", "Folder"], check: ["הושלם", "Done"],
  upload: ["העלאה", "Upload"], spark: ["בינה", "AI"], book: ["לימוד", "Study"], bell: ["התראה", "Alert"], link: ["קשר", "Link"],
};

function Icons() {
  return (
    <section className="mp-card">
      <h2>{L("סט אייקונים", "Icon set")}</h2>
      <p className="mp-sub">{L("קו 1.75 על רשת 24, נמתח פנימה פעם אחת; במעבר עכבר שוב.", "1.75 stroke on a 24 grid, drawn in once; again on hover.")}</p>
      <div className="mp-icons">
        {(Object.keys(LINE_ICONS) as LineIconName[]).map((n) => (
          <button key={n} type="button" className="mp-icon la-host">
            <LineIcon name={n} size={28} play="mount" />
            <span>{L(...ICON_NAMES[n])}</span>
          </button>
        ))}
      </div>
      <div className="mp-sizes">
        {[16, 20, 24, 32].map((s) => <span key={s} className="mp-size la-host"><LineIcon name="spark" size={s} play="hover" /><small>{s}</small></span>)}
      </div>
    </section>
  );
}

function Empty() {
  return (
    <section className="mp-card mp-center">
      <EmptyArt />
      <h2>{L("אין כאן עדיין כלום", "Nothing here yet")}</h2>
      <p className="mp-sub">{L("משימות חדשות יופיעו כאן כשהמחשב יקבל אותן.", "New tasks show up here when the PC gets them.")}</p>
      <button type="button" className="primary mp-btn la-host"><LineIcon name="upload" size={16} play="hover" />{L("הוספת משימה", "Add a task")}</button>
    </section>
  );
}

function Loading() {
  return (
    <section className="mp-card mp-center">
      <LoadingArt label={L("מתחבר למחשב", "Connecting to the PC")} />
      <h2>{L("מתחבר למחשב…", "Connecting to the PC…")}</h2>
      <p className="mp-sub">{L("זה לוקח בדרך כלל כמה שניות.", "This usually takes a few seconds.")}</p>
    </section>
  );
}

function Explainer() {
  const steps: Array<[string, string]> = [["שואלים מהטלפון", "Ask from the phone"], ["המחשב עובד", "The PC does the work"], ["התשובה חוזרת", "The answer comes back"]];
  return (
    <section className="mp-card mp-center">
      <div className="mp-art-wide"><ExplainerArt /></div>
      <ol className="mp-steps">{steps.map((s, i) => <li key={i}>{L(...s)}</li>)}</ol>
    </section>
  );
}

/** The preview page: every part, or the one `?board=` names (one canvas board each). */
export function MotionPreviewPage({ hash }: { hash: string }) {
  const only = previewBoard(hash);
  const show = (b: Board) => only === null || only === b;
  return (
    <div className="page mp-page">
      <header className="mp-head">
        <h1>{L("אייקונים ואיורים מונפשים", "Animated icons and line-art")}</h1>
        <p className="mp-sub">{L("תצוגה לעיצוב בלבד: עוד לא בשימוש בממשק.", "Design preview only: not used in the interface yet.")}</p>
      </header>
      <div className="mp-grid">
        {show("icons") && <Icons />}
        {show("empty") && <Empty />}
        {show("loading") && <Loading />}
        {show("explainer") && <Explainer />}
      </div>
    </div>
  );
}
