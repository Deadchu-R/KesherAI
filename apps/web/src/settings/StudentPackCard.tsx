import { useMemo, useState } from "react";
import { buildStudentPack, mailtoLink, whatsappLink, type PackLang } from "@kesher/shared";
import { clipboardWrite } from "../clipboard";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import "./student-pack.css";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * Settings → Study → "Send KesherAI to a student" (design StudentPack): the ready message a student needs (what it
 * does, where to download, the first three taps) with Copy, Share, WhatsApp and E-mail. Nothing is sent by itself and
 * no model or computer is involved, so it works the same on the phone in remote.
 */
export function StudentPackCard() {
  const [lang, setLang] = useState<PackLang>(getLocale() === "he" ? "he" : "en");
  const [note, setNote] = useState("");
  const pack = useMemo(() => buildStudentPack(lang, note), [lang, note]);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  return (
    <Card as="section" variant="card" className="student-pack">
      <h2>🎓 {L("לשלוח את KesherAI לסטודנט", "Send KesherAI to a student")}</h2>
      <p className="muted small">{L("הודעה מוכנה עם כל מה שצריך: מה זה, מאיפה להוריד ושלוש הפעולות הראשונות. שום דבר לא נשלח מעצמו.", "A ready message with everything needed: what it is, where to download, and the first three taps. Nothing is sent by itself.")}</p>
      <div className="goal-opts" role="radiogroup" aria-label={L("שפת ההודעה", "Message language")}>
        {(["he", "en"] as const).map((l) => (
          <Button type="button" key={l} role="radio" aria-checked={lang === l} className={lang === l ? "on" : ""} onClick={() => setLang(l)}>{l === "he" ? "עברית" : "English"}</Button>
        ))}
      </div>
      <label className="field">
        <span>{L("שורה אישית בהתחלה (לא חובה)", "A personal first line (optional)")}</span>
        <input className="sp-note" type="text" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} placeholder={L("היי דנה,", "Hi Dana,")} />
      </label>
      <pre className="sp-preview" dir={lang === "he" ? "rtl" : "ltr"} lang={lang}>{pack.message}</pre>
      <div className="sp-actions">
        <Button type="button" onClick={() => void clipboardWrite(pack.message).then(() => toast(L("הועתק", "Copied")), () => toast(L("ההעתקה נכשלה", "Copy failed")))}>{L("העתק", "Copy")}</Button>
        {canShare && <Button type="button" onClick={() => void navigator.share({ title: pack.title, text: pack.message }).catch(() => undefined)}>{L("שתף…", "Share…")}</Button>}
        <a className="button" href={whatsappLink(pack.message)} target="_blank" rel="noreferrer noopener">WhatsApp</a>
        <a className="button" href={mailtoLink(pack)}>{L("מייל", "E-mail")}</a>
      </div>
    </Card>
  );
}
