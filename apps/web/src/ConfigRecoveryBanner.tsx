/**
 * Tells the owner that the settings file was found damaged or missing at start, and what was done about it
 * (config-recovery.ts). Stays until "OK".
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { Button } from "./ui/Button.js";

interface Recovery {
  outcome: "restored" | "defaults";
  why: "missing" | "empty" | "damaged";
  kept?: string;
}

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The notice, read once when the app opens. */
export function ConfigRecoveryBanner() {
  const [note, setNote] = useState<Recovery | null>(null);
  useEffect(() => {
    void api<{ recovery: Recovery | null }>("/api/config-recovery").then((r) => setNote(r.recovery), () => undefined);
  }, []);
  if (!note) return null;
  const what = note.why === "missing" ? L("קובץ ההגדרות היה חסר", "The settings file was missing") : L("קובץ ההגדרות היה פגום", "The settings file was damaged");
  const done = note.outcome === "restored"
    ? L("שוחזר העותק התקין האחרון. כדאי לבדוק את השינויים האחרונים בהגדרות.", "The last good copy was restored. Check your latest settings changes.")
    : L("לא נמצא עותק תקין, ולכן ההגדרות חדשות: צריך להזין שוב מפתחות ולצמד שוב את הטלפון. צ'אטים, מודלים וקבצים לא נמחקו.", "No good copy was found, so the settings are new: enter your keys and pair your phone again. Chats, models and files were not deleted.");
  return (
    <p className="error row" role="alert" style={{ padding: "12px 28px", gap: 10 }}>
      <span className="grow">
        {what}. {done}
        {note.kept && <> {L("הקובץ הפגום נשמר כאן:", "The damaged file was kept at:")} <bdi dir="ltr">{note.kept}</bdi></>}
      </span>
      <Button onClick={() => void api("/api/config-recovery", { method: "DELETE" }).then(() => setNote(null), () => undefined)}>{L("הבנתי", "OK")}</Button>
    </p>
  );
}
