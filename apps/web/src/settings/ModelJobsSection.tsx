/**
 * "Models per job" (Settings › General): every job KesherAI runs a model for (chat, the small model beside it,
 * pictures, video, speech both ways, search by meaning, music, 3D, the translator, computer vision) with the model it
 * uses now. A job without one (or whose chosen file is gone) shows the model that fits this computer best:
 * "Suggested: <name> · <size> GB · [Download and use]". Nothing downloads without that tap; "Set up everything
 * missing" asks once with the total size and the free disk. Each tap posts the job's existing setup route, so it
 * works the same from the phone (through the hub). Server side: routes/model-jobs.ts, picking in core model-jobs.ts.
 */
import { listOf, withLists } from "../safe-answer";
import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { useDownloads } from "../Downloads";
import { toast } from "../library";
import { startPolling } from "../poll";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

type JobId = "chat" | "router" | "image" | "video" | "speech-to-text" | "text-to-speech" | "hebrew-voice" | "embedding" | "music" | "3d" | "translator" | "vision";
interface Suggestion { name: string; sizeGb: number; fit: "gpu" | "partial" | "too-big" | "unknown"; onComputer: boolean; setup: string; body?: Record<string, unknown>; canSetup: boolean }
/** A model for the job found on the computer that KesherAI does not use, and why. */
interface Unused { name: string; whyHe: string; whyEn: string }
interface Job { id: JobId; state: "ready" | "busy" | "missing" | "none" | "manual"; current: string | null; suggestion?: Suggestion; link: string; unused?: Unused[] }
interface Jobs { jobs: Job[]; plan: { ids: JobId[]; totalGb: number }; freeGb?: number }

/** Each job's name and what it is for. */
const TEXT: Record<JobId, [string, string, string, string]> = {
  chat: ["צ'אט וקוד", "Chat & code", "כל צ'אט, שיחה קולית ופעולות טקסט", "Every chat, voice mode and text actions"],
  router: ["מודל קטן לצד הראשי", "Small model beside", "בוחר מודל לכל הודעה ועונה על הודעות פשוטות", "Picks a model per message and answers simple ones"],
  image: ["תמונות", "Images", "יצירת תמונות בצ'אט ובעמוד התמונות", "Pictures in chats and on the Images page"],
  video: ["וידאו", "Video", "סרטונים קצרים מתיאור", "Short clips from a description"],
  "speech-to-text": ["דיבור לטקסט", "Speech to text", "מיקרופון, שיחה קולית, הרצאות ופגישות", "Microphone, voice mode, lectures and meetings"],
  "text-to-speech": ["טקסט לדיבור", "Text to speech", "הקראת תשובות באנגלית (Kokoro)", "Reading answers aloud in English (Kokoro)"],
  "hebrew-voice": ["קול לעברית", "Hebrew voice", "הקראה בעברית ושיחה קולית בעברית", "Reading Hebrew aloud and Hebrew voice mode"],
  embedding: ["חיפוש לפי משמעות", "Search by meaning", "מאגרי ידע וחיפוש בשיחות", "Knowledge bases and chat search"],
  music: ["מוזיקה ואפקטים", "Music & SFX", "נבחר ב-ComfyUI (עמוד הצמתים)", "Chosen in ComfyUI (Nodes page)"],
  "3d": ["תלת-ממד", "3D", "נבחר ב-ComfyUI (עמוד הצמתים)", "Chosen in ComfyUI (Nodes page)"],
  translator: ["מתרגם התשובות", "Answer translator", "מתרגם תשובה שיצאה בשפה אחרת", "Translates an answer that came out in another language"],
  vision: ["ראייה לשליטה במחשב", "Vision for computer control", "מוצא כפתורים בצילום מסך", "Finds buttons on a screenshot"],
};

/** The current model as words ("main", "off" and "auto" are settings, not models). */
function currentText(j: Job): string {
  if (j.current === "main") return L("המודל של הצ'אט", "The chat's model");
  if (j.current === "off") return L("כבוי", "Off");
  if (j.current === "auto") return L("אוטומטי", "Auto");
  return j.current ?? L("אין", "None");
}

const fitText = (s: Suggestion) =>
  s.onComputer ? L("כבר במחשב", "already on this computer") : s.fit === "gpu" ? L("נכנס לכרטיס", "fits the card") : s.fit === "partial" ? L("חלקו בזיכרון, איטי יותר", "partly in memory, slower") : "";

/** The jobs a person notices when they have no model: the Settings title names the first such one. */
const NOTICED: Partial<Record<JobId, [string, string]>> = {
  chat: ["חסר מודל לצ'אט", "Chat model missing"],
  image: ["חסר מודל לתמונות", "Image model missing"],
  video: ["חסר מודל לוידאו", "Video model missing"],
  "speech-to-text": ["חסר מודל לדיבור לטקסט", "Speech-to-text model missing"],
  "text-to-speech": ["חסר מודל להקראה", "Read-aloud model missing"],
};
let missing = "";
const watchers = new Set<() => void>();
const watch = (l: () => void) => { watchers.add(l); return () => void watchers.delete(l); };
function setMissing(text: string): void {
  missing = text;
  watchers.forEach((l) => l());
}

/** "Image model missing", from the jobs the card below last loaded; empty when none is, or the card is not shown. */
export function useMissingModel(): string {
  return useSyncExternalStore(watch, () => missing, () => "");
}

/** The "Models per job" card. */
export function ModelJobsSection() {
  const [d, setD] = useState<Jobs | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const done = useDownloads().filter((j) => j.status === "done").length;
  // The lists made real (safe-answer.ts): an older PC or a cut answer leaves the section empty, never crashed.
  const load = () => void api<unknown>(`/api/models/jobs?lang=${getLocale()}`).then((r) => {
    const j = withLists<Jobs>(r, ["jobs"]);
    if (j) setD({ ...j, plan: { ids: listOf<JobId>(j.plan?.ids), totalGb: typeof j.plan?.totalGb === "number" ? j.plan.totalGb : 0 } });
  }, () => undefined);
  useEffect(load, [done]);
  useEffect(() => {
    const job = d?.jobs.find((j) => (j.state === "none" || j.state === "missing") && NOTICED[j.id]);
    setMissing(job ? L(...NOTICED[job.id]!) : "");
    return () => setMissing("");
  }, [d]);
  const anyBusy = !!d?.jobs.some((j) => j.state === "busy");
  useEffect(() => {
    if (!anyBusy) return;
    const id = startPolling(load, 4000, { whenHidden: "pause", skipFirst: true });
    return id;
  }, [anyBusy]);
  if (!d) return null;

  /** Posts one job's setup route; returns an error message or undefined. */
  const start = async (j: Job): Promise<string | undefined> => {
    const s = j.suggestion!;
    try {
      const r = await api<{ message?: string; error?: string }>(s.setup, { method: "POST", ...(s.body ? { body: s.body } : {}) });
      if (r?.message) toast(r.message.replace(/ Tell the user.*$/, ""));
      return undefined;
    } catch (e) {
      return (e as Error).message;
    }
  };
  const one = async (j: Job) => {
    setBusy(j.id);
    const err = await start(j);
    toast(err ?? (j.suggestion!.onComputer ? L(`${j.suggestion!.name} מופעל.`, `Turning on ${j.suggestion!.name}.`) : L("ההורדה התחילה. אפשר לעקוב בעיגול ההורדות.", "The download started; follow it in the downloads circle.")));
    setBusy(null);
    setTimeout(load, 800);
  };
  const all = async () => {
    setAsking(false);
    setBusy("all");
    const failed: string[] = [];
    for (const id of d.plan.ids) {
      const j = d.jobs.find((x) => x.id === id);
      if (!j?.suggestion) continue;
      const err = await start(j);
      if (err) failed.push(`${TEXT[j.id][getLocale() === "he" ? 0 : 1]}: ${err}`);
    }
    toast(failed.length ? L(`חלק לא התחיל: ${failed.join(" · ")}`, `Some did not start: ${failed.join(" · ")}`) : L("הכול התחיל. אפשר לעקוב בעיגול ההורדות.", "Everything started; follow it in the downloads circle."));
    setBusy(null);
    setTimeout(load, 800);
  };
  const he = getLocale() === "he";
  // Jobs chosen elsewhere (music and 3D, in ComfyUI) are not counted.
  const counted = d.jobs.filter((j) => j.state !== "manual");
  const ready = counted.filter((j) => j.state === "ready").length;
  const lowDisk = d.freeGb !== undefined && d.freeGb < d.plan.totalGb + 5;

  return (
    <Card as="section" variant="card" className="stack model-jobs">
      <div className="row" style={{ flexWrap: "wrap", gap: "var(--sp-2)" }}>
        <h2 className="grow">{L("מודל לכל תפקיד", "Models per job")}</h2>
        {counted.length > 0 && <span className={`pill settings-wide ${ready === counted.length ? "good" : "warn"}`}>{L(`${ready} מתוך ${counted.length}`, `${ready} of ${counted.length}`)}</span>}
        {d.plan.ids.length > 0 && !asking && (
          <Button variant="primary" type="button" className="small" disabled={!!busy} onClick={() => setAsking(true)}>{L("הגדר את כל מה שחסר", "Set up everything missing")}</Button>
        )}
      </div>
      <p className="muted small">{L("לכל תפקיד המודל שהוא משתמש בו. כשאין מודל, KesherAI מציע את המתאים ביותר למחשב הזה. שום דבר לא יורד בלי לחיצה שלך.", "The model each job uses. When a job has none, KesherAI suggests the best fit for this computer. Nothing downloads until you tap.")}</p>
      {asking && (
        <Card variant="card" className="stack" role="alertdialog" aria-label={L("אישור הורדה", "Confirm download")}>
          <strong>{L(`להוריד ${d.plan.ids.length} מודלים, כ-${d.plan.totalGb} GB בסך הכול?`, `Download ${d.plan.ids.length} models, about ${d.plan.totalGb} GB in all?`)}</strong>
          <ul className="small" style={{ margin: 0, paddingInlineStart: 18 }}>
            {d.plan.ids.map((id) => {
              const s = d.jobs.find((j) => j.id === id)!.suggestion!;
              return <li key={id}>{TEXT[id][he ? 0 : 1]}: <span dir="ltr">{s.name}</span> · {s.onComputer ? L("כבר במחשב", "on the computer") : `${s.sizeGb} GB`}</li>;
            })}
          </ul>
          {d.freeGb !== undefined && <span className={lowDisk ? "error small" : "muted small"}>{L(`פנוי בכונן המודלים: ${d.freeGb} GB`, `Free on the models drive: ${d.freeGb} GB`)}{lowDisk ? L(" (לא מספיק)", " (not enough)") : ""}</span>}
          <div className="row" style={{ gap: "var(--sp-2)", flexWrap: "wrap" }}>
            <Button variant="primary" type="button" disabled={lowDisk} onClick={() => void all()}>{L("הורד והשתמש", "Download and use")}</Button>
            <Button type="button" onClick={() => setAsking(false)}>{L("ביטול", "Cancel")}</Button>
          </div>
        </Card>
      )}
      <ul className="model-jobs-list" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {d.jobs.map((j) => {
          const s = j.suggestion;
          return (
            <li key={j.id} className="stack model-job" style={{ borderTop: "1px solid var(--border)", padding: "8px 0", gap: "var(--sp-1)" }}>
              <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                <strong className="grow">{TEXT[j.id][he ? 0 : 1]}</strong>
                {j.state === "ready" && <span className="pill good small">{L("מוכן", "Ready")}</span>}
                {j.state === "busy" && <span className="pill small">{L("מתקין…", "Setting up…")}</span>}
                {j.state === "missing" && <span className="pill warn small">{L("הקובץ חסר", "File missing")}</span>}
                {j.state === "none" && <span className="pill small">{L("אין מודל", "No model")}</span>}
              </div>
              <span className="muted small">{TEXT[j.id][he ? 2 : 3]} · <span dir="ltr" style={{ overflowWrap: "anywhere" }}>{currentText(j)}</span> · <a href={j.link}>{L("שנה", "Change")}</a></span>
              {j.unused?.map((u) => (
                <span key={u.name} className="muted small" style={{ overflowWrap: "anywhere" }}>
                  {L("נמצא במחשב ולא בשימוש:", "On this computer, not used:")} <span dir="ltr">{u.name}</span> · {he ? he$(u.whyHe) : u.whyEn}
                </span>
              ))}
              {s && (
                <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                  <span className="grow small">
                    {L("מוצע:", "Suggested:")} <b dir="ltr">{s.name}</b> · {s.onComputer ? fitText(s) : <>{s.sizeGb} GB{fitText(s) ? ` · ${fitText(s)}` : ""}</>}
                  </span>
                  {s.canSetup ? (
                    <Button type="button" className="small" disabled={!!busy} onClick={() => void one(j)}>{busy === j.id ? "…" : s.onComputer ? L("השתמש", "Use it") : L("הורד והשתמש", "Download and use")}</Button>
                  ) : (
                    <span className="muted small">{j.id === "embedding" ? L("אפשר להגדיר רק במחשב עצמו", "Can be set up only on the computer") : j.id === "router" ? L("אחרי שמנוע הצ'אט מותקן", "After the chat engine is installed") : L("המנוע עסוק, נסה שוב עוד רגע", "The engine is busy; try again soon")}</span>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
