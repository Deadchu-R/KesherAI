import { useState } from "react";
import { api, ApiError } from "./api";
import { getLocale } from "./i18n";
import { L } from "./disk-ui";
import { Button } from "./ui/Button.js";

/** Where the permission to scan without a Windows prompt stands (the server's disk-task.ts). */
export type ScanPermission = "off" | "on" | "outdated" | "unavailable";

/**
 * Fast scans without a prompt each time: given or removed only at the computer, after reading what it does.
 *
 * @param p.state - The server's state.
 * @param p.atPc - This browser is on the computer itself (the phone only sees the state).
 * @param p.onChange - The new state after a change.
 */
export function DiskScanPermission({ state, atPc, onChange }: { state: ScanPermission; atPc: boolean; onChange: (s: ScanPermission) => void }) {
  const [asking, setAsking] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (state === "unavailable") return null;
  const on = state !== "off";
  const change = (allow: boolean) => {
    setBusy(true);
    setError("");
    void api<{ scanPermission: ScanPermission }>("/api/pc-health/disk/scan-permission", { method: "POST", body: { allow, confirm: true } }).then(
      (r) => { setBusy(false); setAsking(undefined); onChange(r.scanPermission); },
      (e: Error) => { setBusy(false); setError((getLocale() === "he" && e instanceof ApiError && String(e.body?.errorHe ?? "")) || e.message); },
    );
  };
  return (
    <div className="stack">
      <p className="muted small" dir="auto">
        {on
          ? L("סריקה מהירה רצה בלי לבקש אישור, גם מהטלפון ומהסוכנים.", "Fast scans run without asking, also from the phone and by agents.")
          : atPc
            ? L("אפשר לאשר פעם אחת, ומאז לסרוק מהר בלי חלון אישור, גם מהטלפון.", "Allow it once, then scan fast with no permission window, also from the phone.")
            : L("לסריקה מהירה מהטלפון צריך לאשר פעם אחת במחשב.", "To scan fast from the phone, allow it once at the computer.")}
        {state === "outdated" ? ` ${L("יש גרסה חדשה של הסורק.", "A newer scanner is available.")}` : ""}
      </p>
      {atPc && asking === undefined && (
        <div className="row">
          {state !== "on" && <Button type="button" size="small" onClick={() => setAsking(true)}>{on ? L("עדכן את הסורק", "Update the scanner") : L("אשר סריקה מהירה קבועה", "Allow fast scans")}</Button>}
          {on && <Button type="button" size="small" variant="quiet" onClick={() => setAsking(false)}>{L("בטל את ההרשאה", "Remove permission")}</Button>}
        </div>
      )}
      {atPc && asking !== undefined && (
        <div className="stack">
          <p className="small" dir="auto">
            {asking
              ? L("Windows יציג חלון אישור (של PowerShell). KesherAI יעתיק את הסורק ל-Program Files וייצור משימה מתוזמנת שמריצה רק אותו. הוא קורא שמות וגדלים של קבצים, לא תוכן. כל תוכנה שרצה בחשבון שלך תוכל להפעיל סריקה ולקרוא את התוצאה, כולל שמות של קבצים של משתמשים אחרים במחשב.", "Windows shows a permission window (for PowerShell). KesherAI copies the scanner to Program Files and creates a scheduled task that runs only it. It reads file names and sizes, never contents. Any program running under your account will be able to start a scan and read the result, including the names of other users' files on this computer.")
              : L("Windows יציג חלון אישור. המשימה, הסורק והתוצאות שלו יימחקו.", "Windows shows a permission window. The task, the scanner and its results are deleted.")}
          </p>
          <div className="row">
            <Button type="button" size="small" variant={asking ? "primary" : "danger"} busy={busy} onClick={() => change(asking)}>{asking ? L("המשך", "Continue") : L("הסר", "Remove")}</Button>
            <Button type="button" size="small" variant="quiet" disabled={busy} onClick={() => setAsking(undefined)}>{L("ביטול", "Cancel")}</Button>
          </div>
        </div>
      )}
      {error && <p className="error small" role="alert" dir="auto">{error}</p>}
    </div>
  );
}
