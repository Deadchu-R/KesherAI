import { useState } from "react";
import { api, ApiError, isRemote } from "./api";
import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
type Guide = "samsung" | "hyperos" | "coloros" | "generic";
type Status = "unavailable" | "unauthorized" | "multiple" | "inject-events" | "failed" | "no-error" | "local-only" | "busy";
type Result = { status: Status; manufacturer?: string; guide?: Guide };

const GUIDE_TITLES: Record<Guide, string> = {
  samsung: "Samsung Auto Blocker",
  hyperos: "Xiaomi HyperOS",
  coloros: "ColorOS",
  generic: "Android",
};

const STEPS: Record<Guide, readonly [string, string][]> = {
  samsung: [
    ["בטלפון, פתחו הגדרות ← אבטחה ופרטיות ← חוסם אוטומטי (Auto Blocker).", "On the phone, open Settings → Security and privacy → Auto Blocker."],
    ["אם חוסם אוטומטי פעיל ואתם סומכים על המחשב, כבו אותו בזמן השימוש בשליטה דרך USB.", "If Auto Blocker is on and you trust this computer, turn it off while using USB control."],
  ],
  hyperos: [
    ["בטלפון, פתחו הגדרות ← הגדרות נוספות ← אפשרויות למפתחים.", "On the phone, open Settings → Additional settings → Developer options."],
    ["הפעילו ניפוי באגים ב-USB וגם USB debugging (Security settings). אשרו את ההודעות והפעילו את הטלפון מחדש אם התבקשתם.", "Enable both USB debugging and USB debugging (Security settings). Confirm the prompts and restart the phone if prompted."],
  ],
  coloros: [
    ["בטלפון, פתחו הגדרות ← הגדרות נוספות או הגדרות מערכת ← אפשרויות למפתחים.", "On the phone, open Settings → Additional settings or System settings → Developer options."],
    ["הפעילו ניפוי באגים ב-USB. אם מופיעה האפשרות Disable permission monitoring, הפעילו אותה בזמן השימוש בשליטה דרך USB.", "Enable USB debugging. If Disable permission monitoring appears, turn it on while using USB control."],
  ],
  generic: [
    ["פתחו את אפשרויות המפתחים בטלפון ובדקו שניפוי באגים ב-USB פעיל.", "Open Developer options on the phone and check that USB debugging is enabled."],
    ["אם היצרן מציג הרשאה נפרדת לשליטה בקלט דרך USB, בדקו אותה.", "If the manufacturer offers a separate USB input control permission, check that setting."],
  ],
};

const MESSAGES: Record<Status, [string, string]> = {
  unavailable: ["לא ניתן לקרוא את הטלפון. בדקו ש-ADB זמין במחשב ושהטלפון מחובר בכבל נתונים עם ניפוי באגים ב-USB.", "Could not read the phone. Check that ADB is available on this computer and that the phone is connected with a data cable and USB debugging enabled."],
  unauthorized: ["בטלו את נעילת הטלפון ואשרו את המחשב בחלון ניפוי באגים ב-USB.", "Unlock the phone and allow this computer in the USB debugging prompt."],
  multiple: ["השאירו רק מכשיר Android אחד מחובר ב-USB ונסו שוב.", "Leave only one Android device connected by USB and try again."],
  "inject-events": ["Android חסם קלט דרך USB עם שגיאת INJECT_EVENTS.", "Android blocked USB input with an INJECT_EVENTS permission error."],
  failed: ["בדיקת הקלט נכשלה. בטלו את נעילת הטלפון, בדקו את החיבור ונסו שוב.", "The input check failed. Unlock the phone, check the connection, and try again."],
  "no-error": ["בדיקת הקלט הסתיימה ללא שגיאת הרשאה.", "The input check finished without a permission error."],
  "local-only": ["הריצו את הבדיקה במחשב שמריץ את KesherAI.", "Run the check from the computer that runs KesherAI."],
  busy: ["בדיקת קלט כבר מתבצעת. נסו שוב בעוד רגע.", "An input check is already running. Try again in a moment."],
};

/** Checks the connected phone and shows recovery steps for its Android settings. */
export function AndroidInputDiagnostics() {
  const [result, setResult] = useState<Result>();
  const [manual, setManual] = useState<Guide>();
  const [busy, setBusy] = useState(false);
  const remote = isRemote();

  const check = async () => {
    setBusy(true);
    setResult(undefined);
    try {
      const next = await api<Result>("/api/phones/input-diagnostics", { method: "POST" });
      setResult(next);
    } catch (error) {
      setResult({ status: error instanceof ApiError && error.status === 403 ? "local-only" :
        error instanceof ApiError && error.status === 429 ? "busy" : "failed" });
    } finally {
      setBusy(false);
    }
  };

  const status = remote ? "local-only" : result?.status;
  const guide = status === "inject-events" ? result?.guide ?? "generic" : manual;
  return (
    <div className="stack">
      <h3>{L("אבחון שליטה בטלפון Android", "Android input diagnostics")}</h3>
      <div>
        <button type="button" disabled={busy || remote} onClick={() => void check()}>
          {busy ? L("בודק…", "Checking…") : result ? L("בדיקה חוזרת", "Check again") : L("בדיקת קלט דרך USB", "Check USB input")}
        </button>
      </div>
      <div role="status">
        {result?.manufacturer && <p dir="auto">{L("יצרן שזוהה", "Detected manufacturer")} · {result.manufacturer}</p>}
        {status && <p>{L(...MESSAGES[status])}</p>}
      </div>
      {status !== "inject-events" && (
        <label>
          {L("הוראות לפי יצרן", "Setup instructions by manufacturer")}{" "}
          <select value={manual ?? ""} onChange={(event) => setManual((event.target.value || undefined) as Guide | undefined)}>
            <option value="">{L("בחירת יצרן", "Choose a manufacturer")}</option>
            <option value="samsung">{GUIDE_TITLES.samsung}</option>
            <option value="hyperos">{GUIDE_TITLES.hyperos}</option>
            <option value="coloros">{GUIDE_TITLES.coloros}</option>
          </select>
        </label>
      )}
      {guide && (
        <div>
          <h4>{GUIDE_TITLES[guide]}</h4>
          <ol>
            {STEPS[guide].map(([he, en]) => <li key={en}>{L(he, en)}</li>)}
            <li>{L("חברו שוב את כבל ה-USB, אשרו את המחשב אם תתבקשו והריצו בדיקה חוזרת.", "Reconnect the USB cable, allow this computer if prompted, and run the check again.")}</li>
          </ol>
        </div>
      )}
    </div>
  );
}
