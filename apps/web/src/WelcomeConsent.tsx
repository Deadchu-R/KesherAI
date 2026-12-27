/**
 * The welcome's consent step (the WelcomeConsent* boards): may KesherAI download a model by itself? "Ask first" is the
 * default; "up to 16 GB" / "up to 32 GB" save the consent (`engines.autoModelGb`), and the card under the choices says
 * what will happen now. Loaded only when the step shows. Works from the phone: the computer downloads.
 */
import { useEffect, useState } from "react";
import type { AutoSetupView } from "@kesher/shared";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const gb = (n: number) => `⁦${n < 10 ? n.toFixed(1) : Math.round(n)} GB⁩`;

/** The consent sizes the step offers. */
const SIZES = [0, 16, 32];

/** The download folder, as `/api/welcome/check` gives it (the quiet download saves there). */
interface Drive {
  id: string;
  dir: string;
  freeGb?: number;
}

/**
 * The step.
 *
 * @param props - `onBack` and `onNext`.
 */
export function WelcomeConsentStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const [view, setView] = useState<AutoSetupView | null>(null);
  const [drive, setDrive] = useState<Drive | undefined>();
  useEffect(() => {
    void api<AutoSetupView>("/api/engines/auto-setup").then(setView, () => undefined);
    void api<{ drives: Drive[] }>("/api/welcome/check?roles=").then((c) => setDrive(c.drives.find((d) => d.id === "models")), () => undefined);
  }, []);
  const consent = view?.consentGb ?? 0;
  const choose = (autoModelGb: number) => void api<AutoSetupView>("/api/engines/auto-setup", { method: "PUT", body: { autoModelGb } }).then(setView, (e: Error) => toast(e.message));
  const sizes = SIZES.includes(consent) ? SIZES : [...SIZES, consent];
  const m = view?.starter;
  const where = drive ? L(` לתיקייה ⁦${drive.dir}⁩`, ` to ⁦${drive.dir}⁩`) : "";
  const left = drive?.freeGb !== undefined && m ? L(` נשארים ${gb(drive.freeGb - m.sizeGb)} פנויים.`, ` ${gb(drive.freeGb - m.sizeGb)} stays free.`) : "";
  return (
    <section className="welcome-body">
      <h2>{L("להוריד מודל לבד?", "Download a model by itself?")}</h2>
      <p className="welcome-lead">{L("אפשר לשנות בכל רגע בהגדרות ← המחשב ← התקנה אוטומטית.", "You can change this any time in Settings → Computer → Set up by itself.")}</p>
      <div className="welcome-options" role="radiogroup" aria-label={L("להוריד מודל לבד?", "Download a model by itself?")}>
        {sizes.map((n) => (
          <button key={n} type="button" role="radio" aria-checked={n === consent} className={n === consent ? "welcome-option picked" : "welcome-option"} disabled={!view} onClick={() => choose(n)}>
            <span aria-hidden="true">{n === consent ? "◉" : "○"}</span>
            <b>{n === 0 ? L("לשאול קודם", "Ask first") : L(`לבד, עד ${gb(n)}`, `By itself, up to ${gb(n)}`)}</b>
            <small>{n === 0 ? L("שום מודל לא יורד בלי לחיצה שלך.", "No model downloads without your press.") : n === 16 ? L("מודל הפתיחה שמתאים למחשב יורד ברקע.", "The starter model that suits this computer downloads in the background.") : L("מאפשר גם מודלים גדולים יותר.", "Allows bigger models too.")}</small>
          </button>
        ))}
      </div>
      {view && (
        <Card variant="card" className="stack" role="status" aria-live="polite">
          {view.model === "ask-first" ? (
            <span className="muted small">{L("כרגע: לא יורד כלום. כפתורי ״הורד״ מהשלב הקודם ממשיכים לעבוד.", "Now: nothing downloads. The Download buttons of the step before keep working.")}</span>
          ) : view.model === "have-model" ? (
            <span className="small">{L("כבר מוגדר מודל צ'אט, אז שום דבר לא יורד.", "A chat model is already set up, so nothing downloads.")}</span>
          ) : view.model === "no-starter" || !m ? (
            <span className="small">{L("אין מודל פתיחה שמתאים למחשב הזה. שום דבר לא יורד.", "No starter model suits this computer. Nothing downloads.")}</span>
          ) : view.model === "too-big" ? (
            <span className="small" dir="auto">{L(`${m.name} (${gb(m.sizeGb)}) גדול מהמותר. שום דבר לא יורד.`, `${m.name} (${gb(m.sizeGb)}) is over the size you allowed. Nothing downloads.`)}</span>
          ) : view.model === "no-room" ? (
            <span className="small error" dir="auto">{L(`✕ אין מספיק מקום: צריך ${gb(m.sizeGb + 5)} פנויים (המודל ועוד 5 GB)${drive?.freeGb !== undefined ? `, ויש ${gb(drive.freeGb)}` : ""}. שום דבר לא יורד.`, `✕ Not enough space: ${gb(m.sizeGb + 5)} must be free (the model and 5 GB)${drive?.freeGb !== undefined ? `, and there are ${gb(drive.freeGb)}` : ""}. Nothing downloads.`)}</span>
          ) : (
            <>
              <strong dir="auto">{m.name} · {gb(m.sizeGb)}</strong>
              <span className="muted small" dir="auto">{L(`יירד בדקות הקרובות${where}.${left} אם משחק רץ, זה מחכה.`, `Downloads in the next minutes${where}.${left} If a game is running, it waits.`)}</span>
            </>
          )}
        </Card>
      )}
      <div className="welcome-actions">
        <Button onClick={onBack}>{L("חזרה", "Back")}</Button>
        <span className="grow" />
        <Button variant="primary" onClick={onNext}>{L("המשך", "Continue")}</Button>
      </div>
    </section>
  );
}
