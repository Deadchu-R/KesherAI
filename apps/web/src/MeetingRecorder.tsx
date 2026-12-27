import { useEffect, useRef, useState } from "react";
import { api, withToken } from "./api";
import { getLocale, he$ } from "./i18n";
import { encodeWav } from "./Mic";
import { toast } from "./library";
import { openMic } from "./mic-access";
import { startPolling } from "./poll";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const PIECE_SEC = 30;

interface Started { day: string; meeting: { id: string } }

/**
 * Records a meeting: your microphone plus the call's sound (the desktop app
 * captures what the computer plays), turns each half minute into text with
 * the speech engine (the microphone and the call apart, so it knows who
 * spoke: you or the others), and when you stop, the model writes the summary,
 * decisions and action items. Nothing leaves this computer unless your
 * speech or chat engine is a cloud one.
 *
 * @param props.suggestedTitle - The call window's title, if one is in front.
 * @param props.onDone - Called with the meeting's day when it is written up.
 */
export function MeetingRecorder({ suggestedTitle, onDone }: { suggestedTitle?: string; onDone: (day: string) => void }) {
  const [state, setState] = useState<"idle" | "asking" | "recording" | "finishing">("idle");
  const [title, setTitle] = useState(suggestedTitle ?? "");
  const [secs, setSecs] = useState(0);
  const [pieces, setPieces] = useState({ sent: 0, done: 0 });
  const [callSound, setCallSound] = useState(true);
  const [error, setError] = useState("");
  const rec = useRef<{ stop: () => Promise<void> } | null>(null);

  useEffect(() => {
    if (state !== "recording") return;
    const id = setInterval(() => setSecs((x) => x + 1), 1000);
    return () => clearInterval(id);
  }, [state]);
  useEffect(() => () => void rec.current?.stop(), []);

  const start = async () => {
    setError("");
    let mic: MediaStream;
    try {
      mic = await openMic({ channelCount: 1, echoCancellation: true, noiseSuppression: true });
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    // The call's sound: the desktop app grants the screen's audio ("loopback"); we drop the picture.
    let sys: MediaStream | undefined;
    try {
      sys = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      sys.getVideoTracks().forEach((t) => t.stop());
      if (!sys.getAudioTracks().length) sys = undefined;
    } catch {
      sys = undefined;
    }
    setCallSound(!!sys);
    const started = await api<Started>("/api/journal/meetings", { method: "POST", body: { title: title || L("פגישה", "Meeting") } });
    const ctx = new AudioContext({ sampleRate: 16000 });
    const mute = ctx.createGain();
    mute.gain.value = 0; // record without playing the call back through the speakers
    mute.connect(ctx.destination);
    let queue = Promise.resolve();
    // The microphone and the call's sound are transcribed apart, so the transcript tells "Me" from "Others".
    const channel = (stream: MediaStream, who: "me" | "others" | undefined) => {
      const src = ctx.createMediaStreamSource(stream);
      const node = ctx.createScriptProcessor(4096, 1, 1);
      src.connect(node);
      node.connect(mute);
      let chunks: Float32Array[] = [];
      let peak = 0;
      let pieceStart = Date.now();
      const flush = () => {
        const loud = peak > 0.02;
        const wav = chunks.length && loud ? encodeWav(chunks, ctx.sampleRate) : undefined;
        const t = pieceStart;
        chunks = [];
        peak = 0;
        pieceStart = Date.now();
        if (!wav) return; // silence: nothing to transcribe
        setPieces((p) => ({ ...p, sent: p.sent + 1 }));
        queue = queue.then(async () => {
          try {
            // The server transcribes it, adds it to the meeting, and keeps the call's audio for telling speakers apart.
            const q = `t=${t}${who ? `&who=${who}` : ""}`;
            const res = await fetch(withToken(`/api/journal/meetings/${started.day}/${started.meeting.id}/audio?${q}`), { method: "POST", headers: { "content-type": "audio/wav" }, body: wav });
            const j = (await res.json()) as { text?: string; error?: string; code?: string };
            if (j.code === "needs-setup") throw new Error(L("צריך להגדיר דיבור-לטקסט: הגדרות ← דיבור.", "Set up speech to text first: Settings → Speech."));
            if (!res.ok) throw new Error(j.error ?? String(res.status));
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setPieces((p) => ({ ...p, done: p.done + 1 }));
          }
        });
      };
      node.onaudioprocess = (e) => {
        const d = e.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(d));
        for (let i = 0; i < d.length; i += 64) peak = Math.max(peak, Math.abs(d[i]!));
        if (Date.now() - pieceStart >= PIECE_SEC * 1000) flush();
      };
      return { flush, stop: () => { node.disconnect(); src.disconnect(); } };
    };
    // Without the call's sound, the microphone hears everyone in the room: no labels then.
    const channels = [channel(mic, sys ? "me" : undefined), ...(sys ? [channel(sys, "others")] : [])];
    rec.current = {
      stop: async () => {
        rec.current = null;
        channels.forEach((c) => { c.flush(); c.stop(); });
        [mic, sys].forEach((st) => st?.getTracks().forEach((t) => t.stop()));
        void ctx.close();
        setState("finishing");
        await queue;
        try {
          await api(`/api/journal/meetings/${started.day}/${started.meeting.id}/finish`, { method: "POST", body: {} });
          toast(L("הפגישה סוכמה", "The meeting is written up"));
        } catch (e) {
          setError((e as Error).message);
        }
        setState("idle");
        setSecs(0);
        setPieces({ sent: 0, done: 0 });
        onDone(started.day);
      },
    };
    setSecs(0);
    setState("recording");
  };

  if (state === "idle")
    return (
      <>
        <Button type="button" onClick={() => { setTitle(suggestedTitle ?? ""); setState("asking"); }}>{L("הקלט פגישה", "Record a meeting")}</Button>
        {error && <span className="error small">{error}</span>}
      </>
    );
  if (state === "asking")
    return (
      <div className="dialog-backdrop" role="presentation" onClick={() => setState("idle")}>
        <form className="dialog card stack" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void start(); }}>
          <strong>{L("הקלטת פגישה", "Record a meeting")}</strong>
          <p className="muted small">{L("מקליט את המיקרופון ואת הקול של השיחה, הופך כל חצי דקה לטקסט, ובסוף כותב סיכום, החלטות ומשימות. נשמר רק הטקסט.", "Records your microphone and the call's sound, turns each half minute into text, and at the end writes a summary, decisions and action items. Only the text is kept.")}</p>
          <SpeakersOption />
          <RecordingOption />
          <p className="small">{L("ספר למשתתפים שאתה מקליט.", "Tell the other people you are recording.")}</p>
          <label className="stack"><span>{L("שם הפגישה", "Meeting name")}</span><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={L("למשל: סנכרון שבועי", "e.g. Weekly sync")} /></label>
          {error && <p className="error small">{error}</p>}
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <Button type="button" onClick={() => setState("idle")}>{L("ביטול", "Cancel")}</Button>
            <Button variant="primary" type="submit">{L("התחל להקליט", "Start recording")}</Button>
          </div>
        </form>
      </div>
    );
  return (
    <div className="meeting-rec" role="status">
      <span className="rec-dot" aria-hidden />
      <strong dir="ltr">{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}</strong>
      <span className="muted small">
        {state === "finishing" ? L("כותב את הסיכום…", "Writing it up…") : callSound ? L("מקליט אותך ואת השיחה", "Recording you and the call") : L("מקליט רק את המיקרופון", "Recording the microphone only")}
        {pieces.sent > pieces.done ? L(` · מתמלל ${pieces.sent - pieces.done}`, ` · transcribing ${pieces.sent - pieces.done}`) : ""}
      </span>
      {state === "recording" && <Button variant="primary" type="button" onClick={() => void rec.current?.stop()}>{L("עצור וסכם", "Stop and write up")}</Button>}
      {error && <span className="error small">{error}</span>}
    </div>
  );
}

/** Keep the recording, so the transcript follows playback (off: deleted after the write-up), and for how long. */
function RecordingOption() {
  const [opt, setOpt] = useState<{ keep: boolean; days: number } | null>(null);
  useEffect(() => void api<{ keep: boolean; days?: number }>("/api/journal/recordings").then((r) => setOpt({ keep: r.keep, days: r.days ?? 30 }), () => undefined), []);
  if (opt === null) return null;
  const save = (body: { keep?: boolean; days?: number }) => void api<{ keep: boolean; days: number }>("/api/journal/recordings", { method: "PUT", body }).then(setOpt);
  const choices = [7, 30, 90, 365];
  return (
    <div className="stack" style={{ gap: "var(--sp-1)" }}>
      <label className="check">
        <input type="checkbox" checked={opt.keep} onChange={(e) => save({ keep: e.target.checked })} />
        {L("לשמור את ההקלטה (התמלול עוקב אחרי הניגון)", "Keep the recording (the transcript follows playback)")}
      </label>
      {opt.keep && (
        <>
          <label className="row small" style={{ gap: "var(--sp-2)" }}>
            {L("לשמור למשך:", "Keep for:")}
            <select value={opt.days} onChange={(e) => save({ days: Number(e.target.value) })}>
              {[...new Set([...choices, opt.days])].sort((a, b) => a - b).map((d) => <option key={d} value={d}>{d === 365 ? L("שנה", "1 year") : L(`${d} ימים`, `${d} days`)}</option>)}
            </select>
          </label>
          <p className="muted small">{L(`ההקלטה נשמרת רק במחשב הזה, כ-115 MB לשעה, ונמחקת אחרי ${opt.days} ימים (התמלול והסיכום נשארים). אפשר למחוק אותה בכל פגישה.`, `The recording stays on this computer only, about 115 MB an hour, and is deleted after ${opt.days} days (the transcript and write-up stay). You can delete it from any meeting.`)}</p>
        </>
      )}
    </div>
  );
}

/** The option to tell the people on the call apart, with its one-time download. */
function SpeakersOption() {
  const [st, setSt] = useState<{ on: boolean; ready: boolean; busy: boolean; sizeMb: number } | null>(null);
  const load = () => void api<{ on: boolean; ready: boolean; busy: boolean; sizeMb: number }>("/api/journal/speakers").then(setSt, () => undefined);
  useEffect(load, []);
  useEffect(() => {
    if (!st?.busy) return;
    const id = startPolling(load, 3000, { whenHidden: "pause", skipFirst: true });
    return id;
  }, [st?.busy]);
  if (!st) return null;
  return (
    <div className="stack" style={{ gap: "var(--sp-1)" }}>
      <label className="check">
        <input type="checkbox" checked={st.on} onChange={(e) => void api<typeof st>("/api/journal/speakers", { method: "PUT", body: { on: e.target.checked } }).then(setSt)} />
        {L("להפריד בין הדוברים בשיחה (דובר 1, דובר 2…)", "Tell the people on the call apart (speaker 1, speaker 2…)")}
      </label>
      {st.on && (
        <p className="muted small">
          {st.ready
            ? L("קול השיחה נשמר עד שהסיכום נכתב, ואז נמחק.", "The call's sound is kept until the write-up, then deleted.")
            : st.busy
              ? L("מוריד את מודל הפרדת הדוברים… אפשר לעקוב בעיגול ההורדות.", "Downloading the speaker model… follow it in the downloads circle.")
              : L(`צריך פעם אחת מודל קטן (בערך ${st.sizeMb} MB). `, `Needs a small model once (about ${st.sizeMb} MB). `)}
          {!st.ready && !st.busy && <Button variant="link" type="button" onClick={() => void api("/api/journal/speakers/setup", { method: "POST" }).then(() => setSt({ ...st, busy: true }))}>{L("הורד", "Download")}</Button>}
        </p>
      )}
    </div>
  );
}
