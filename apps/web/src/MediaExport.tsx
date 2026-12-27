import { useEffect, useMemo, useRef, useState } from "react";
import { checkMediaEdit, type MediaEdit } from "@kesher/shared";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { mayResend } from "./media-edit-keep";
import { netFailure } from "./net-errors";
import { estimateBytes, sizeText, type ExportChoice } from "./media-timeline";
import { estimateSoundBytes } from "./media-sound";
import type { SurfaceItem } from "./surfaces";
import { Segmented } from "./ui/Segmented";

/*
 * The export sheet of the phone editor, for video and for sound (design PhoneMediaExport): what the render looks like,
 * its estimated size, then the render on the PC with its progress. Only the edit list and the files' ids are sent
 * (`POST /api/media/export`, followed by `GET /api/media/export/:job`).
 */

export const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** A time as m:ss.t (h:mm:ss.t from an hour). */
export function preciseClock(sec: number): string {
  const t = Math.max(0, Math.round(sec * 10) / 10);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t - h * 3600 - m * 60;
  const ss = s.toFixed(1).padStart(4, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** The export job as the PC reports it. */
interface ExportState {
  state: "running" | "done" | "error";
  progress: number;
  path?: string;
  error?: string;
}

/** One row of choices in the export sheet. */
function Choices<T extends string | number>({ label, value, options, text, onPick }: { label: string; value: T; options: readonly T[]; text: (v: T) => string; onPick: (v: T) => void }) {
  return (
    <div className="me-choice">
      <span className="muted small">{label}</span>
      <div dir="ltr">
        <Segmented kind="radio" aria-label={label} value={String(value)} options={options.map((o) => ({ id: String(o), label: text(o) }))}
          onChange={(id) => { const o = options.find((x) => String(x) === id); if (o !== undefined) onPick(o); }} />
      </div>
    </div>
  );
}

/**
 * The export sheet (design PhoneMediaExport): size, frame rate and quality, the estimated file size, then the render on
 * the PC with its progress. The sheet sends the edit list and the file's id only.
 */
export function ExportSheet({ item, sources, seconds, audio = false, edit, onClose, onExported }: { item: SurfaceItem; sources: readonly string[]; seconds: number; audio?: boolean; edit: MediaEdit; onClose: () => void; onExported: (path: string) => void }) {
  const [choice, setChoice] = useState<ExportChoice>({ height: 720, fps: 30, quality: "medium" });
  const [job, setJob] = useState<string>();
  const [st, setSt] = useState<ExportState>();
  const [lost, setLost] = useState(false);
  const [error, setError] = useState("");
  /** True while an export is being sent again after the network dropped (the edit stays here meanwhile). */
  const [resending, setResending] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => {
    alive.current = false;
  }, []);
  const total = seconds;
  const problem = useMemo(() => {
    try {
      checkMediaEdit(edit, sources.length);
      return item.convId ? "" : L("אין צ'אט לשמור בו את הקובץ", "There is no chat to save the file in");
    } catch (e) {
      return (e as Error).message;
    }
  }, [edit, item.convId, sources.length]);

  // Follows the render; a lost connection keeps the job (it runs on the PC) and tries again.
  useEffect(() => {
    if (!job) return;
    let dead = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = (): void => {
      void api<ExportState>(`/api/media/export/${job}`).then(
        (s) => {
          if (dead) return;
          setLost(false);
          setSt(s);
          if (s.state === "done" && s.path) {
            onExported(s.path);
            toast(L("נשמרה גרסה חדשה.", "Saved a new version."));
          } else if (s.state === "running") timer = setTimeout(poll, 1000);
        },
        () => {
          if (dead) return;
          setLost(true);
          timer = setTimeout(poll, 3000);
        },
      );
    };
    poll();
    return () => {
      dead = true;
      clearTimeout(timer);
    };
  }, [job]);

  /** Sends the render; when the network is down (the request never reached the PC) it is sent again every 3 s. */
  const start = async (): Promise<void> => {
    setError("");
    for (let tries = 0; ; tries++) {
      try {
        const r = await api<{ job: string }>("/api/media/export", { method: "POST", body: { conversation: item.convId, sources, edit, ...choice } });
        setResending(false);
        setSt({ state: "running", progress: 0 });
        setJob(r.job);
        return;
      } catch (e) {
        if (!mayResend(netFailure(e), tries) || !alive.current) {
          setResending(false);
          setError((e as Error).message);
          return;
        }
        setResending(true);
        await new Promise((ok) => setTimeout(ok, 3000));
        if (!alive.current) return;
      }
    }
  };
  const running = st?.state === "running";
  return (
    <div className="me-sheet me-export-sheet" role="dialog" aria-label={L("ייצוא", "Export")}>
      <div className="me-sheet-row">
        <button type="button" className="ghost me-icon" onClick={onClose} disabled={running} aria-label={L("סגירה", "Close")}>✕</button>
        <strong className="grow">{audio ? L("ייצוא סאונד", "Export sound") : L("ייצוא וידאו", "Export video")}</strong>
      </div>
      {st?.state === "done" ? (
        <>
          <p role="status">{audio ? L("הסאונד מוכן והוא ברשימת הגרסאות.", "The sound is ready, in the versions list.") : L("הסרטון מוכן והוא ברשימת הגרסאות.", "The video is ready, in the versions list.")}</p>
          <button type="button" className="me-export" onClick={onClose}>{L("סיום", "Done")}</button>
        </>
      ) : (
        <>
          {!audio && <Choices label={L("גודל", "Size")} value={choice.height} options={[720, 1080] as const} text={(v) => `${v}p`} onPick={(height) => setChoice({ ...choice, height })} />}
          {!audio && <Choices label={L("קצב פריימים", "Frame rate")} value={choice.fps} options={[24, 30, 60] as const} text={(v) => `${v}`} onPick={(fps) => setChoice({ ...choice, fps })} />}
          {!audio && <Choices label={L("איכות", "Quality")} value={choice.quality} options={["low", "medium", "high"] as const} text={(v) => (v === "low" ? L("נמוכה", "Low") : v === "medium" ? L("בינונית", "Medium") : L("גבוהה", "High"))} onPick={(quality) => setChoice({ ...choice, quality })} />}
          <p className="me-estimate" dir="auto">{L("גודל משוער", "About")} <strong dir="ltr">{sizeText(audio ? estimateSoundBytes(total) : estimateBytes(total, choice))}</strong> · <span dir="ltr">{preciseClock(total)}</span></p>
          {(problem || error) && <p className="me-error" role="alert">{problem || error}</p>}
          {running ? (
            <div className="me-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((st?.progress ?? 0) * 100)} aria-label={L("התקדמות הייצוא", "Export progress")}>
              <span style={{ width: `${Math.round((st?.progress ?? 0) * 100)}%` }} />
              <small>{Math.round((st?.progress ?? 0) * 100)}%{lost ? ` · ${L("החיבור אבד, מנסה שוב (העבודה נמשכת במחשב)", "connection lost, retrying (the PC keeps working)")}` : ""}</small>
            </div>
          ) : (
            <>
              {resending && <p className="me-error" role="status" dir="auto">{L("אין חיבור למחשב. העריכה נשמרה כאן ותישלח שוב לבד.", "No connection to the PC. The edit is kept here and will be sent again by itself.")}</p>}
              <button type="button" className="me-export" onClick={() => void start()} disabled={!!problem || resending}>{st?.state === "error" ? L("ניסיון חוזר", "Try again") : L("ייצוא", "Export")}</button>
            </>
          )}
          {st?.state === "error" && <p className="me-error" role="alert">{st.error}</p>}
        </>
      )}
    </div>
  );
}
