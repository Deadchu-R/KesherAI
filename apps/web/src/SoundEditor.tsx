import { useEffect, useMemo, useRef, useState } from "react";
import type { SoundOp } from "@kesher/shared";
import { withToken } from "./api";
import { getLocale } from "./i18n";
import { toast } from "./library";
import { ExportSheet, L, preciseClock } from "./MediaExport";
import { SPEED_MAX, SPEED_MIN } from "./media-surface";
import { NEEDS_RANGE, opText, soundApply, soundEdit, soundLayout, soundLength, soundLocate, type SoundTool } from "./media-sound";
import { fitPps, history, push, redo, undo, type History } from "./media-timeline";
import { SoundTimeline } from "./SoundTimeline";
import { checkKeptSound, dropKept, keepEdit, keepStore, readKept } from "./media-edit-keep";
import type { MediaEditorProps } from "./MediaEditor";
import type { Marks } from "./media-surface";

/*
 * The phone editor's sound mode (design PhoneMediaEditorSound), opened for a sound file: the same layout as the video
 * editor (top bar, viewer, transport, timeline, one row of tools and slider sheets) with a waveform track. The edit is
 * a list of `SoundOp`s of the opened file (media-sound.ts); Export sends that list and the file's id to the PC, which
 * renders the ORIGINAL (`POST /api/media/export`). The player plays the PC's small proxy; fade, gain, silence and
 * normalize are heard in the export, not in the preview.
 */

/** The tools of the row, in order, with their icon. */
const TOOLS: Array<{ tool: SoundTool; icon: string; he: string; en: string }> = [
  { tool: "trim", icon: "✂", he: "חיתוך לקטע", en: "Trim" },
  { tool: "cut", icon: "⌫", he: "הסרה", en: "Cut" },
  { tool: "fade", icon: "◢", he: "דהייה", en: "Fade" },
  { tool: "gain", icon: "🔊", he: "עוצמה", en: "Gain" },
  { tool: "normalize", icon: "≋", he: "נרמול", en: "Normalize" },
  { tool: "mute", icon: "🔇", he: "השתקה", en: "Silence" },
  { tool: "speed", icon: "⏱", he: "מהירות", en: "Speed" },
];

/**
 * The full-screen sound editor.
 *
 * @param props - See `MediaEditorProps`.
 */
export default function SoundEditor({ item, info, peaks, title, onClose, onExported }: MediaEditorProps) {
  const duration = info.duration ?? 0;
  /** An unfinished edit of this file kept on this device (media-edit-keep.ts). */
  const [kept] = useState(() => readKept(keepStore(), info.id, checkKeptSound));
  const [hist, setHist] = useState<History<SoundOp[]>>(() => history<SoundOp[]>(kept ?? []));
  const ops = hist.now;
  /** Whether there is something to lose: a change made here, or an edit brought back from before. */
  const dirty = hist.past.length > 0 || !!kept?.length;
  // Keep the edit after every change, so a dropped connection or a reload does not lose it.
  useEffect(() => {
    if (dirty) keepEdit(keepStore(), info.id, ops);
  }, [ops]);
  const pieces = useMemo(() => soundLayout(ops, duration), [ops, duration]);
  const total = soundLength(pieces);
  const [at, setAt] = useState(0);
  const [pps, setPps] = useState(0);
  const [sel, setSel] = useState<Marks>();
  const [playing, setPlaying] = useState(false);
  const [sheet, setSheet] = useState<{ kind: "gain" | "speed"; value: number }>();
  const [exporting, setExporting] = useState(false);
  const aud = useRef<HTMLAudioElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const now = useRef({ pieces, at });
  now.current = { pieces, at };
  const playIndex = useRef(0);

  useEffect(() => {
    if (!pps && root.current) setPps(fitPps(total, root.current.clientWidth || 390));
  }, [pps, total]);
  useEffect(() => {
    root.current?.focus();
  }, []);

  /** Puts the player on a result time: its source time and speed. */
  const aim = (t: number): void => {
    const a = aud.current, loc = soundLocate(now.current.pieces, t);
    if (!a || !loc) return;
    a.playbackRate = now.current.pieces[loc.index]!.speed;
    if (Math.abs(a.currentTime - loc.time) > 0.05) a.currentTime = loc.time;
    playIndex.current = loc.index;
  };
  useEffect(() => {
    if (!playing) aim(at);
  }, [at, pieces, playing]);

  // Playing: the proxy plays piece by piece; the end of a piece jumps to where the next one starts in the source.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const loop = (): void => {
      const a = aud.current;
      const list = now.current.pieces;
      const i = playIndex.current, p = list[i];
      if (a && p) {
        if (a.currentTime >= p.from + p.len * p.speed - 0.03 || a.ended) {
          const next = list[i + 1];
          if (next) {
            playIndex.current = i + 1;
            a.playbackRate = next.speed;
            if (Math.abs(a.currentTime - next.from) > 0.05) a.currentTime = next.from;
          } else {
            a.pause();
            setPlaying(false);
            setAt(soundLength(list));
            return;
          }
        } else setAt(p.at + Math.max(0, a.currentTime - p.from) / p.speed);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const play = (): void => {
    const a = aud.current;
    if (!a) return;
    if (playing) {
      a.pause();
      setPlaying(false);
      return;
    }
    const start = at >= total - 0.05 ? 0 : at;
    if (start !== at) setAt(start);
    aim(start);
    void a.play().then(() => setPlaying(true), () => toast(L("הנגן לא התחיל", "The player did not start")));
  };

  const seek = (t: number): void => setAt(Math.min(total, Math.max(0, t)));
  /** A range around the playhead (a fifth of the sound, at least a second), or none. */
  const toggleSel = (): void => {
    if (sel) return setSel(undefined);
    const len = Math.min(total, Math.max(1, total / 5));
    const start = Math.min(at, total - len);
    setSel({ start: Math.round(start * 100) / 100, end: Math.round((start + len) * 100) / 100 });
  };
  const apply = (tool: SoundTool, value = 0): void => {
    const r = soundApply(ops, tool, sel, value, total);
    if ("error" in r) return toast(r.error === "range" ? L("סמנו קודם קטע בציר הזמן (כפתור טווח)", "Select a range on the timeline first (Range button)") : L("אי אפשר להסיר את הכול", "Cannot cut everything"));
    setHist((h) => push(h, r.ops));
    // These change the timeline: the range is gone with them. The others keep it, to stack another tool on it.
    if (tool === "trim" || tool === "cut" || tool === "speed") {
      setSel(undefined);
      setAt(0);
    }
  };
  const pick = (tool: SoundTool): void => {
    if (NEEDS_RANGE[tool] && !sel) return void toast(L("סמנו קודם קטע בציר הזמן (כפתור טווח)", "Select a range on the timeline first (Range button)"));
    if (tool === "gain") setSheet({ kind: "gain", value: 0 });
    else if (tool === "speed") setSheet({ kind: "speed", value: 1 });
    else apply(tool);
  };
  const close = (): void => {
    if (dirty && !window.confirm(L("לצאת בלי לייצא? העריכה תאבד.", "Leave without exporting? The edit is lost."))) return;
    dropKept(keepStore(), info.id);
    onClose();
  };
  const onKey = (e: React.KeyboardEvent): void => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === " ") play();
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") setHist(e.shiftKey ? redo : undo);
    else if (e.key === "Escape") (sheet ? () => setSheet(undefined) : close)();
    else return;
    e.preventDefault();
  };

  const he = getLocale() === "he";
  const silentEdits = ops.some((o) => o.op === "fade" || o.op === "gain" || o.op === "mute" || o.op === "normalize");
  return (
    <div ref={root} className="media-editor" role="dialog" aria-modal="true" aria-label={`${L("עריכת סאונד", "Sound editor")}: ${title}`} tabIndex={-1} onKeyDown={onKey}>
      <header className="me-top">
        <button type="button" className="ghost me-icon" onClick={close} aria-label={L("סגירת העורך", "Close the editor")}>✕</button>
        <strong className="grow" dir="auto">{title}</strong>
        <button type="button" className="me-export" onClick={() => setExporting(true)} disabled={!ops.length || !total}>{L("ייצוא", "Export")}</button>
      </header>
      <div className="me-viewer me-sound-view" dir="ltr">
        <audio ref={aud} src={withToken(`/api/media/${info.id}/proxy`)} preload="auto" aria-label={title} />
        <span className="me-note" aria-hidden>♪</span>
        <span className="muted" dir="auto">{sel ? <>{L("טווח", "Range")} <bdi dir="ltr">{preciseClock(sel.start)} – {preciseClock(sel.end)} ({(sel.end - sel.start).toFixed(1)} s)</bdi></> : L("לא נבחר טווח", "No range selected")}</span>
      </div>
      <div className="me-transport">
        <button type="button" className="me-play" onClick={play} aria-label={playing ? L("השהיה", "Pause") : L("ניגון", "Play")}>{playing ? "❚❚" : "▶"}</button>
        <span className="me-clock" dir="ltr">{preciseClock(at)} <span className="muted">/ {preciseClock(total)}</span></span>
        <span className="grow" />
        <button type="button" className="ghost me-icon" onClick={() => setHist(undo)} disabled={!hist.past.length} aria-label={L("ביטול פעולה", "Undo")}>↶</button>
        <button type="button" className="ghost me-icon" onClick={() => setHist(redo)} disabled={!hist.future.length} aria-label={L("שחזור פעולה", "Redo")}>↷</button>
      </div>
      {pps > 0 && (
        <SoundTimeline pieces={pieces} peaks={peaks} info={info} at={at} pps={pps} sel={sel} label={L("ציר זמן: גרירה לגלילה, צביטה לזום, הקשה כפולה להתאמה, ידיות לשינוי הטווח", "Timeline: drag to scrub, pinch to zoom, double-tap to fit, handles change the range")} onSeek={seek} onZoom={setPps} onSel={setSel} />
      )}
      {ops.length > 0 && (
        <ol className="me-steps" aria-label={L("הפעולות עד כה", "Steps so far")}>
          {ops.map((o, i) => <li key={i} dir="auto">{opText(o, he)}</li>)}
        </ol>
      )}
      {silentEdits && <small className="muted">{L("דהייה, עוצמה, השתקה ונרמול נשמעים בקובץ המיוצא, לא בתצוגה המקדימה", "Fade, gain, silence and normalize are heard in the export, not in the preview")}</small>}
      {sheet ? (
        <div className="me-sheet" role="group" aria-label={sheet.kind}>
          <div className="me-sheet-row">
            <button type="button" className="ghost me-icon" onClick={() => setSheet(undefined)} aria-label={L("ביטול", "Cancel")}>✕</button>
            <strong className="grow">
              {sheet.kind === "gain" ? L("עוצמה בקטע", "Range gain") : `${L("מהירות", "Speed")}${sel ? "" : ` (${L("כל הקובץ", "whole file")})`}`}
              {": "}
              <span dir="ltr">{sheet.kind === "gain" ? `${sheet.value > 0 ? "+" : ""}${sheet.value} dB` : `${sheet.value.toFixed(2)}×`}</span>
            </strong>
            <button type="button" className="me-ok" onClick={() => { const s = sheet; setSheet(undefined); apply(s.kind, s.value); }} aria-label={L("אישור", "Apply")}>✓</button>
          </div>
          <input type="range" dir="ltr" min={sheet.kind === "gain" ? -12 : SPEED_MIN} max={sheet.kind === "gain" ? 12 : SPEED_MAX} step={sheet.kind === "gain" ? 1 : 0.05} value={sheet.value} onChange={(e) => setSheet({ ...sheet, value: Number(e.target.value) })} aria-label={sheet.kind} autoFocus />
        </div>
      ) : (
        <nav className="me-tools" aria-label={L("כלים", "Tools")}>
          <button type="button" onClick={toggleSel} aria-pressed={!!sel}><span aria-hidden>⟷</span>{sel ? L("ניקוי טווח", "Clear range") : L("טווח", "Range")}</button>
          {TOOLS.map((t) => (
            <button key={t.tool} type="button" onClick={() => pick(t.tool)} disabled={NEEDS_RANGE[t.tool] && !sel} title={NEEDS_RANGE[t.tool] && !sel ? L("סמנו קודם טווח", "Select a range first") : ""}>
              <span aria-hidden>{t.icon}</span>{L(t.he, t.en)}
            </button>
          ))}
        </nav>
      )}
      {exporting && <ExportSheet item={item} sources={[info.id]} seconds={total} audio edit={soundEdit(ops)} onClose={() => setExporting(false)} onExported={(path) => { dropKept(keepStore(), info.id); onExported(path); }} />}
    </div>
  );
}
