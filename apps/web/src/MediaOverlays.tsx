import { useEffect, useState } from "react";
import { MAX_TEXT_CHARS, TEXT_POSITIONS, TEXT_SIZES, type AudioLane, type TextOverlay } from "@kesher/shared";
import { api } from "./api";
import { L, preciseClock } from "./MediaExport";
import { musicLane, musicSettings, type MusicSettings } from "./media-sound";
import { SOUND_FILES, type PrepInfo } from "./media-surface";
import type { SurfaceItem } from "./surfaces";

/*
 * The Text and Music sheets of the phone video editor (design PhoneMediaEditorText). A text is a line over the picture
 * (content, size, place, start and end on the timeline) drawn by the PC with FFmpeg's drawtext; music is a sound file of
 * the chat laid under the picture with a volume and a fade in and out, mixed by the PC (amix). Both only fill in a
 * value and call back; the edit itself is changed by `media-sound.ts` in the editor.
 */

/** One row of segmented choices (the look of the export sheet's rows). */
function Seg<T extends string>({ label, value, options, text, onPick }: { label: string; value: T; options: readonly T[]; text: (v: T) => string; onPick: (v: T) => void }) {
  return (
    <div className="me-choice" role="radiogroup" aria-label={label}>
      <span className="muted small">{label}</span>
      <div className="me-seg">
        {options.map((o) => (
          <button key={o} type="button" role="radio" aria-checked={o === value} className={o === value ? "on" : ""} onClick={() => onPick(o)}>{text(o)}</button>
        ))}
      </div>
    </div>
  );
}

/** A labelled slider with its value. */
function Slide({ label, value, min, max, step, show, onChange }: { label: string; value: number; min: number; max: number; step: number; show: string; onChange: (v: number) => void }) {
  return (
    <label className="me-slide">
      <span className="muted small">{label}: <span dir="ltr">{show}</span></span>
      <input type="range" dir="ltr" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

const SIZE_TEXT: Record<TextOverlay["size"], [string, string]> = { small: ["קטן", "Small"], medium: ["בינוני", "Medium"], large: ["גדול", "Large"] };
const POS_TEXT: Record<TextOverlay["pos"], [string, string]> = { top: ["למעלה", "Top"], middle: ["באמצע", "Middle"], bottom: ["למטה", "Bottom"] };

/**
 * The sheet of one text: what it says, its size and place, and the moments it shows from and to.
 *
 * @param p - `t` is the text (changed live through `onChange`, so the viewer shows it); `total` the edit's length.
 */
export function TextSheet(p: { t: TextOverlay; total: number; isNew: boolean; onChange: (t: TextOverlay) => void; onApply: () => void; onDelete: () => void; onClose: () => void }) {
  const { t } = p;
  const set = (patch: Partial<TextOverlay>): void => p.onChange({ ...t, ...patch });
  return (
    <div className="me-sheet me-text-sheet" role="group" aria-label={L("טקסט", "Text")}>
      <div className="me-sheet-row">
        <button type="button" className="ghost me-icon" onClick={p.onClose} aria-label={L("ביטול", "Cancel")}>✕</button>
        <strong className="grow">{L("טקסט על הסרטון", "Text on the video")}</strong>
        {!p.isNew && <button type="button" className="ghost me-icon" onClick={p.onDelete} aria-label={L("מחיקת הטקסט", "Delete the text")}>🗑</button>}
        <button type="button" className="me-ok" onClick={p.onApply} disabled={!t.text.trim()} aria-label={L("אישור", "Apply")}>✓</button>
      </div>
      <input className="me-text-input" dir="auto" value={t.text} maxLength={MAX_TEXT_CHARS} onChange={(e) => set({ text: e.target.value })} placeholder={L("מה לכתוב?", "What should it say?")} aria-label={L("תוכן הטקסט", "Text content")} autoFocus />
      <Seg label={L("גודל", "Size")} value={t.size} options={TEXT_SIZES} text={(v) => L(...SIZE_TEXT[v])} onPick={(size) => set({ size })} />
      <Seg label={L("מיקום", "Position")} value={t.pos} options={TEXT_POSITIONS} text={(v) => L(...POS_TEXT[v])} onPick={(pos) => set({ pos })} />
      <Slide label={L("התחלה", "Start")} value={t.from} min={0} max={Math.max(0.1, p.total - 0.1)} step={0.1} show={preciseClock(t.from)} onChange={(from) => set({ from, to: Math.max(t.to, Math.min(p.total, from + 0.5)) })} />
      <Slide label={L("סוף", "End")} value={t.to} min={0.1} max={Math.max(0.2, p.total)} step={0.1} show={preciseClock(t.to)} onChange={(to) => set({ to, from: Math.min(t.from, Math.max(0, to - 0.5)) })} />
    </div>
  );
}

/** Prepares one chat file (the PC's media prep) and waits for its length and sound. */
async function prepare(conversation: string, path: string): Promise<PrepInfo> {
  let st = await api<PrepInfo>("/api/media/prep", { method: "POST", body: { conversation, path } });
  for (let i = 0; st.state !== "done"; i++) {
    if (st.state === "error" || i > 120) throw new Error(st.error || "The file could not be prepared");
    await new Promise((r) => setTimeout(r, 700));
    st = await api<PrepInfo>(`/api/media/prep/${st.id}`);
  }
  return st;
}

/**
 * The sheet of one music lane: first the chat's sound files to pick from, then the start, volume and fades.
 *
 * @param p - `lane` is the lane being edited (none: a new one); `extras` are the songs already prepared (sources 1...)
 *   and `addSource` records another and returns its source number.
 */
export function MusicSheet(p: { item: SurfaceItem; total: number; at: number; lane?: AudioLane | undefined; extras: readonly PrepInfo[]; addSource: (i: PrepInfo) => number; onApply: (l: AudioLane) => void; onDelete: () => void; onClose: () => void }) {
  const [src, setSrc] = useState(p.lane?.src ?? 0);
  const [files, setFiles] = useState<string[]>();
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [s, setS] = useState<MusicSettings>(() => (p.lane ? musicSettings(p.lane) : { start: Math.round(p.at * 10) / 10, volume: 0.6, fadeIn: 1, fadeOut: 2 }));
  const song = src ? p.extras[src - 1] : undefined;
  useEffect(() => {
    if (src || !p.item.convId) return;
    let dead = false;
    void api<{ files: Array<{ path: string }> }>(`/api/conversations/${p.item.convId}/files`).then(
      (r) => !dead && setFiles(r.files.map((f) => f.path).filter((f) => SOUND_FILES.test(f))),
      () => !dead && setFiles([]),
    );
    return () => {
      dead = true;
    };
  }, [src, p.item.convId]);
  const choose = async (path: string): Promise<void> => {
    if (!p.item.convId) return;
    setBusy(path);
    setErr("");
    try {
      setSrc(p.addSource(await prepare(p.item.convId, path)));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const len = song?.duration ?? 0;
  return (
    <div className="me-sheet me-music-sheet" role="group" aria-label={L("מוזיקה", "Music")}>
      <div className="me-sheet-row">
        <button type="button" className="ghost me-icon" onClick={p.onClose} aria-label={L("ביטול", "Cancel")}>✕</button>
        <strong className="grow">{L("מוזיקה מתחת לסרטון", "Music under the video")}</strong>
        {p.lane && <button type="button" className="ghost me-icon" onClick={p.onDelete} aria-label={L("הסרת המוזיקה", "Remove the music")}>🗑</button>}
        {song && <button type="button" className="me-ok" onClick={() => p.onApply(musicLane(src, len, p.total, s))} aria-label={L("אישור", "Apply")}>✓</button>}
      </div>
      {!song ? (
        <>
          <span className="muted small">{L("קבצי הסאונד של הצ'אט", "This chat's sound files")}</span>
          {files === undefined ? <span role="status">…</span> : files.length === 0 ? <span className="muted">{L("אין קבצי סאונד בצ'אט. בקשו מהמודל ליצור מוזיקה.", "No sound files in this chat. Ask the model to make some music.")}</span> : (
            <ul className="me-files">
              {files.map((f) => (
                <li key={f}><button type="button" onClick={() => void choose(f)} disabled={!!busy} dir="ltr">{busy === f ? "…" : "♪"} {f.split("/").pop()}</button></li>
              ))}
            </ul>
          )}
          {err && <p className="me-error" role="alert">{err}</p>}
        </>
      ) : (
        <>
          <span className="muted small" dir="ltr">♪ {preciseClock(len)}</span>
          <Slide label={L("התחלה", "Start")} value={s.start} min={0} max={Math.max(0.1, p.total - 0.5)} step={0.1} show={preciseClock(s.start)} onChange={(start) => setS({ ...s, start })} />
          <Slide label={L("עוצמה", "Volume")} value={s.volume} min={0} max={1.5} step={0.05} show={`${Math.round(s.volume * 100)}%`} onChange={(volume) => setS({ ...s, volume })} />
          <Slide label={L("דהייה פנימה", "Fade in")} value={s.fadeIn} min={0} max={5} step={0.5} show={`${s.fadeIn.toFixed(1)} s`} onChange={(fadeIn) => setS({ ...s, fadeIn })} />
          <Slide label={L("דהייה החוצה", "Fade out")} value={s.fadeOut} min={0} max={5} step={0.5} show={`${s.fadeOut.toFixed(1)} s`} onChange={(fadeOut) => setS({ ...s, fadeOut })} />
          <small className="muted">{L("המוזיקה נשמעת בקובץ המיוצא, לא בתצוגה המקדימה", "The music is heard in the export, not in the preview")}</small>
        </>
      )}
    </div>
  );
}
