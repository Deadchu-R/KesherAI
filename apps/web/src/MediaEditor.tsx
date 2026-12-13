import { useCallback, useEffect, useRef, useState } from "react";
import type { MediaEdit, TextOverlay } from "@kesher/shared";
import { withToken } from "./api";
import { toast } from "./library";
import { ExportSheet, L, preciseClock } from "./MediaExport";
import { MediaTimeline } from "./MediaTimeline";
import { MusicSheet, TextSheet } from "./MediaOverlays";
import { type PrepInfo } from "./media-surface";
import { checkKeptVideo, dropKept, keepEdit, keepStore, readKept } from "./media-edit-keep";
import { laneLength, newText, putLane, putText, removeText } from "./media-sound";
import { editLen, fitPps, history, locate, push, redo, removeClip, setClip, setTransition, splitAt, starts, undo, wholeFile, type History } from "./media-timeline";
import SoundEditor from "./SoundEditor";
import type { SurfaceItem } from "./surfaces";
import "./media-editor.css";

/** A word with its times in seconds, as returned by `/api/conversations/:id/files/transcript?words=true`. */
interface TranscriptWord {
  start: number;
  end: number;
  text: string;
}

/*
 * The phone video editor (design PhoneMediaEditor, PhoneMediaExport, PhoneMediaEditorText), one lazy chunk opened full
 * screen from the media panel's "Edit" (a sound file opens the sound mode, `SoundEditor.tsx`). The viewer plays the PC's small proxy; the timeline and the tools change a MediaEdit (the edit
 * list, a few KB; media-timeline.ts holds the logic); Export sends that list and the file's id to the PC, which renders
 * the ORIGINAL (`POST /api/media/export`). Nothing here reads a path or the original file.
 */

/** What a slider sheet changes. */
type Tool = "speed" | "volume" | "fade";
const RANGE: Record<Tool, { min: number; max: number; step: number }> = {
  speed: { min: 0.25, max: 4, step: 0.05 },
  volume: { min: 0, max: 2, step: 0.05 },
  fade: { min: 0, max: 1.5, step: 0.1 },
};

/** The props of the phone editor. */
export interface MediaEditorProps {
  item: SurfaceItem;
  /** The finished prep of the file being edited (proxy and sprite ready). */
  info: PrepInfo;
  peaks?: Uint8Array | undefined;
  title: string;
  /** Leaves the editor. */
  onClose: () => void;
  /** A render finished: the new file's path in the chat's folder (the panel lists it as a new version). */
  onExported: (path: string) => void;
}

/**
 * The full-screen phone editor: a sound file opens the sound mode, a video the video editor.
 *
 * @param props - See {@link MediaEditorProps}.
 */
export default function MediaEditor(p: MediaEditorProps) {
  return p.info.kind === "audio" ? <SoundEditor {...p} /> : <VideoEditor {...p} />;
}

/** The sheet the Text and Music tools open, in place of the tool row. */
type Panel = { kind: "text"; i: number; t: TextOverlay } | { kind: "music"; i: number };

/**
 * The video editor: viewer, transport row, timeline, contextual tool row, slider sheets, the Text and Music sheets and
 * the export sheet.
 */
function VideoEditor({ item, info, peaks, title, onClose, onExported }: MediaEditorProps) {
  const duration = info.duration ?? 0;
  /** An unfinished edit of this file kept on this device (a reload over remote lost it before; media-edit-keep.ts). */
  const [kept] = useState(() => readKept(keepStore(), info.id, (v) => checkKeptVideo(v, duration)));
  const [hist, setHist] = useState<History<MediaEdit>>(() => history(kept?.edit ?? wholeFile(duration)));
  /** The edit while a finger or a slider is changing it (not yet an undo step). */
  const [draft, setDraft] = useState<MediaEdit>();
  const edit = draft ?? hist.now;
  const total = editLen(edit);
  const [at, setAt] = useState(0);
  const [pps, setPps] = useState(0);
  const [selected, setSelected] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [tool, setTool] = useState<{ kind: Tool; value: number }>();
  const [exporting, setExporting] = useState(false);
  const [panel, setPanel] = useState<Panel>();
  /** The songs of the music lanes: source 1 is `extras[0]` (the opened video is source 0). */
  const [extras, setExtras] = useState<PrepInfo[]>(() => kept?.extras ?? []);
  /** Whether there is something to lose: a change made here, or an edit brought back from before. */
      const dirty = hist.past.length > 0 || !!kept;
      /** Words from whisper (with times), fetched once for the opened file; undefined while loading or when unavailable. */
       const [words, setWords] = useState<TranscriptWord[] | undefined>(undefined);
       // Keep the edit after every change, so a dropped connection or a reload does not lose it.
       useEffect(() => {
       if (dirty) keepEdit(keepStore(), info.id, { edit: hist.now, extras });
       }, [hist.now, extras]);
       // Fetch word-level transcript for the opened video (whisper on this computer). Fails silently when STT is not set up
       // or the file has no speech; the timeline simply shows no word bars then.
       const fetchWords = useCallback(async () => {
       if (!item.convId || !item.path) return;
       try {
       const res = await fetch(withToken(`/api/conversations/${item.convId}/files/transcript`), {
       method: "POST",
       headers: { "content-type": "application/json" },
       body: JSON.stringify({ path: item.path, words: true }),
       });
       if (!res.ok) return;
       const data = (await res.json()) as { parts?: Array<{ words?: TranscriptWord[] }> };
       const all = (data.parts ?? []).flatMap((p) => p.words ?? []);
       if (all.length) setWords(all);
       } catch {
       // Network or parse failure: leave the timeline without word bars.
       }
       }, [item.convId, item.path]);
       useEffect(() => {
       void fetchWords();
       }, [fetchWords]);
  const vid = useRef<HTMLVideoElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const now = useRef({ edit, at, playing });
  now.current = { edit, at, playing };
  /** The clip being played (so the loop only looks for the next one when this one ends). */
  const playIndex = useRef(0);

  // The first zoom shows the whole edit across the phone's width.
  useEffect(() => {
    if (!pps && root.current) setPps(fitPps(total, root.current.clientWidth || 390));
  }, [pps, total]);
  useEffect(() => {
    root.current?.focus();
  }, []);

  /** Puts the viewer on a clip: its time, speed and volume (the audio element tops at 1; louder is for the render). */
  const aim = (e: MediaEdit, t: number): void => {
    const v = vid.current, loc = locate(e, t);
    if (!v || !loc) return;
    const c = e.video[loc.index]!;
    v.playbackRate = c.speed ?? 1;
    v.volume = Math.min(1, c.volume ?? 1);
    if (Math.abs(v.currentTime - loc.time) > 0.05) v.currentTime = loc.time;
    playIndex.current = loc.index;
  };
  // Scrubbing and editing while paused move the viewer to the playhead.
  useEffect(() => {
    if (!playing) aim(edit, at);
  }, [at, edit, playing]);

  // Playing: the proxy plays stretch by stretch; a clip's end jumps to the next clip's start (no render needed).
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const loop = (): void => {
      const v = vid.current;
      const { edit: e } = now.current;
      const i = playIndex.current, c = e.video[i];
      if (v && c) {
        if (v.currentTime >= c.to - 0.03 || v.ended) {
          const next = e.video[i + 1];
          if (next) {
            playIndex.current = i + 1;
            v.playbackRate = next.speed ?? 1;
            v.volume = Math.min(1, next.volume ?? 1);
            if (Math.abs(v.currentTime - next.from) > 0.05) v.currentTime = next.from;
          } else {
            v.pause();
            setPlaying(false);
            setAt(editLen(e));
            return;
          }
        } else {
          setAt(starts(e)[i]! + Math.max(0, v.currentTime - c.from) / (c.speed ?? 1));
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const play = (): void => {
    const v = vid.current;
    if (!v) return;
    if (playing) {
      v.pause();
      setPlaying(false);
      return;
    }
    const start = at >= total - 0.05 ? 0 : at;
    if (start !== at) setAt(start);
    aim(edit, start);
    void v.play().then(() => setPlaying(true), () => toast(L("הנגן לא התחיל", "The player did not start")));
  };

  const commit = (next: MediaEdit | undefined): void => {
    if (next) setHist((h) => push(h, next));
    setDraft(undefined);
  };
  const seek = (t: number): void => setAt(Math.min(total, Math.max(0, t)));
  const doSplit = (): void => {
    const r = splitAt(edit, at);
    if (!r) return toast(L("אי אפשר לפצל כאן (קצר מ-0.1 שנ')", "Cannot split here (a piece would be under 0.1 s)"));
    commit(r.edit);
    setSelected(r.index);
  };
  const doDelete = (): void => {
    const next = removeClip(edit, selected);
    if (!next) return toast(L("חייב להישאר קטע אחד לפחות", "At least one clip must stay"));
    commit(next);
    setSelected(-1);
    setAt((t) => Math.min(t, editLen(next)));
  };
  const doUndo = (): void => {
    setHist(undo);
    setSelected(-1);
  };
  const doRedo = (): void => {
    setHist(redo);
    setSelected(-1);
  };
  const openTool = (kind: Tool): void => {
    const c = edit.video[selected];
    if (!c) return;
    setTool({ kind, value: kind === "speed" ? (c.speed ?? 1) : kind === "volume" ? (c.volume ?? 1) : (c.into?.seconds ?? 0) });
  };
  const slide = (value: number): void => {
    if (!tool) return;
    setTool({ ...tool, value });
    setDraft(tool.kind === "fade" ? setTransition(hist.now, selected, value) : setClip(hist.now, selected, { [tool.kind]: value }));
  };
  const close = (): void => {
    if (dirty && !window.confirm(L("לצאת בלי לייצא? העריכה תאבד.", "Leave without exporting? The edit is lost."))) return;
    dropKept(keepStore(), info.id);
    onClose();
  };

  const onKey = (e: React.KeyboardEvent): void => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === " ") play();
    else if (e.key === "s" || e.key === "S") doSplit();
    else if ((e.key === "Delete" || e.key === "Backspace") && selected >= 0) doDelete();
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") (e.shiftKey ? doRedo : doUndo)();
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") doRedo();
    else if (e.key === "Escape") (panel ? () => setPanel(undefined) : tool ? cancelTool : close)();
    else return;
    e.preventDefault();
  };
  const cancelTool = (): void => {
    setTool(undefined);
    setDraft(undefined);
  };
  const applyTool = (): void => {
    setTool(undefined);
    commit(draft);
  };

  /** Records a prepared song as a source (reusing its number when it is already one); the opened video is source 0. */
  const addSource = (i: PrepInfo): number => {
    const at0 = extras.findIndex((x) => x.id === i.id);
    if (at0 >= 0) return at0 + 1;
    setExtras((v) => [...v, i]);
    return extras.length + 1;
  };
  /** The texts that show now (and the one being edited, drawn live), for the viewer. */
  const shown: TextOverlay[] = panel?.kind === "text" ? [panel.t] : (edit.texts ?? []).filter((t) => at >= t.from && at <= t.to);
  /** The rows under the timeline: each text, each song, and each spoken word (when whisper gave word times). */
      const bars = [
        ...(edit.texts ?? []).map((t) => ({ from: t.from, to: t.to, label: `T ${t.text}`, row: 0 })),
        ...edit.lanes.map((l, k) => ({ from: l.start, to: l.start + laneLength(l, extras[l.src - 1]?.duration ?? 0), label: `♪ ${k + 1}`, row: 1 })),
        ...(words ?? []).map((w) => ({ from: w.start, to: w.end, label: w.text, row: 2 })),
      ];
  const sel = edit.video[selected];
  return (
    <div ref={root} className="media-editor" role="dialog" aria-modal="true" aria-label={`${L("עריכת וידאו", "Video editor")}: ${title}`} tabIndex={-1} onKeyDown={onKey}>
      <header className="me-top">
        <button type="button" className="ghost me-icon" onClick={close} aria-label={L("סגירת העורך", "Close the editor")}>✕</button>
        <strong className="grow" dir="auto">{title}</strong>
        <button type="button" className="me-export" onClick={() => setExporting(true)} disabled={!total}>{L("ייצוא", "Export")}</button>
      </header>
      <div className="me-viewer" dir="ltr">
        <video ref={vid} src={withToken(`/api/media/${info.id}/proxy`)} playsInline preload="auto" aria-label={title} onEnded={() => undefined} />
        {shown.map((t, k) => <span key={k} className={`me-overlay-text pos-${t.pos} size-${t.size}`} dir="auto">{t.text}</span>)}
      </div>
      <div className="me-transport">
        <button type="button" className="me-play" onClick={play} aria-label={playing ? L("השהיה", "Pause") : L("ניגון", "Play")}>{playing ? "❚❚" : "▶"}</button>
        <span className="me-clock" dir="ltr">{preciseClock(at)} <span className="muted">/ {preciseClock(total)}</span></span>
        <span className="grow" />
        <button type="button" className="ghost me-icon" onClick={doUndo} disabled={!hist.past.length} aria-label={L("ביטול פעולה", "Undo")}>↶</button>
        <button type="button" className="ghost me-icon" onClick={doRedo} disabled={!hist.future.length} aria-label={L("שחזור פעולה", "Redo")}>↷</button>
      </div>
      {pps > 0 && (
        <MediaTimeline
          edit={edit}
          at={at}
          pps={pps}
          selected={selected}
          info={info}
          peaks={peaks}
          bars={bars}
          label={L("ציר זמן: גרירה לגלילה, צביטה לזום, הקשה כפולה להתאמה, לחיצה ארוכה לסידור מחדש", "Timeline: drag to scrub, pinch to zoom, double-tap to fit, press and hold to reorder")}
          onSeek={seek}
          onSelect={setSelected}
          onZoom={setPps}
          onChange={(e, done) => (done ? commit(e) : setDraft(e))}
        />
      )}
      {!panel && !tool && (edit.texts?.length || edit.lanes.length) ? (
        <ul className="me-steps" aria-label={L("טקסטים ומוזיקה", "Texts and music")}>
          {(edit.texts ?? []).map((t, i) => <li key={`t${i}`}><button type="button" onClick={() => { setAt(t.from); setPanel({ kind: "text", i, t }); }} dir="auto">T {t.text}</button></li>)}
          {edit.lanes.map((_, i) => <li key={`m${i}`}><button type="button" onClick={() => setPanel({ kind: "music", i })}>♪ {L("מוזיקה", "Music")} {i + 1}</button></li>)}
        </ul>
      ) : null}
      {panel?.kind === "text" ? (
        <TextSheet t={panel.t} total={total} isNew={panel.i < 0} onChange={(t) => setPanel({ ...panel, t })} onApply={() => { commit(putText(hist.now, panel.i, panel.t)); setPanel(undefined); }} onDelete={() => { commit(removeText(hist.now, panel.i)); setPanel(undefined); }} onClose={() => setPanel(undefined)} />
      ) : panel?.kind === "music" ? (
        <MusicSheet item={item} total={total} at={at} lane={hist.now.lanes[panel.i]} extras={extras} addSource={addSource} onApply={(l) => { commit(putLane(hist.now, panel.i, l)); setPanel(undefined); }} onDelete={() => { commit(putLane(hist.now, panel.i, undefined)); setPanel(undefined); }} onClose={() => setPanel(undefined)} />
      ) : tool ? (
        <div className="me-sheet" role="group" aria-label={tool.kind}>
          <div className="me-sheet-row">
            <button type="button" className="ghost me-icon" onClick={cancelTool} aria-label={L("ביטול", "Cancel")}>✕</button>
            <strong className="grow">
              {tool.kind === "speed" ? L("מהירות", "Speed") : tool.kind === "volume" ? L("עוצמה", "Volume") : L("מעבר מהקטע הקודם", "Fade in from the clip before")}
              {": "}
              <span dir="ltr">{tool.kind === "speed" ? `${tool.value.toFixed(2)}×` : tool.kind === "volume" ? `${Math.round(tool.value * 100)}%` : tool.value ? `${tool.value.toFixed(1)} s` : L("חיתוך ישר", "plain cut")}</span>
            </strong>
            <button type="button" className="me-ok" onClick={applyTool} aria-label={L("אישור", "Apply")}>✓</button>
          </div>
          <input type="range" dir="ltr" {...RANGE[tool.kind]} value={tool.value} onChange={(e) => slide(Number(e.target.value))} aria-label={tool.kind} autoFocus />
          {tool.kind === "volume" && tool.value > 1 && <small className="muted">{L("מעל 100% נשמע רק בייצוא", "Above 100% is heard only in the export")}</small>}
        </div>
      ) : (
        <nav className="me-tools" aria-label={L("כלים", "Tools")}>
          <button type="button" onClick={doSplit}><span aria-hidden>✂</span>{L("פיצול", "Split")}</button>
          {sel && <button type="button" onClick={doDelete}><span aria-hidden>🗑</span>{L("מחיקה", "Delete")}</button>}
          {sel && <button type="button" onClick={() => openTool("speed")}><span aria-hidden>⏱</span>{L("מהירות", "Speed")}</button>}
          {sel && <button type="button" onClick={() => openTool("volume")}><span aria-hidden>🔊</span>{L("עוצמה", "Volume")}</button>}
          {sel && <button type="button" onClick={() => openTool("fade")} disabled={selected === 0} title={selected === 0 ? L("אין קטע לפניו", "Nothing before the first clip") : ""}><span aria-hidden>◢</span>{L("מעבר", "Fade")}</button>}
          <button type="button" onClick={() => setPanel({ kind: "text", i: -1, t: newText(at, total) })}><span aria-hidden>T</span>{L("טקסט", "Text")}</button>
          <button type="button" onClick={() => setPanel({ kind: "music", i: -1 })}><span aria-hidden>♪</span>{L("מוזיקה", "Music")}</button>
        </nav>
      )}
      {exporting && <ExportSheet item={item} sources={[info.id, ...extras.map((x) => x.id)]} seconds={editLen(hist.now)} edit={hist.now} onClose={() => setExporting(false)} onExported={(path) => { dropKept(keepStore(), info.id); onExported(path); }} />}
    </div>
  );
}

