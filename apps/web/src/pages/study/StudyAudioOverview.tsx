import { useEffect, useMemo, useRef, useState } from "react";
import { hasVoiceFor, overviewScript, speechChunks } from "@kesher/shared";
import { SpeedSelect, useSpeed } from "../../MediaSpeed";
import { speak, stopSpeaking } from "../../Speak";
import { L } from "./common";
import { Button } from "../../ui/Button";

/** The phone app's own voice plugin, when the page runs inside the app (Speak.tsx talks to it). */
const hasNativeVoice = (): boolean => !!(window as unknown as { Capacitor?: { Plugins?: { KesherSpeech?: unknown } } }).Capacitor?.Plugins?.KesherSpeech;

/** The language tags of the voices this browser or webview has (empty when none), kept up to date as voices load. */
function useVoiceLangs(): string[] | "native" {
  const [langs, setLangs] = useState<string[]>(() => (typeof speechSynthesis === "undefined" ? [] : speechSynthesis.getVoices().map((v) => v.lang)));
  useEffect(() => {
    if (typeof speechSynthesis === "undefined") return;
    const load = () => setLangs(speechSynthesis.getVoices().map((v) => v.lang));
    speechSynthesis.addEventListener("voiceschanged", load);
    return () => speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);
  return hasNativeVoice() ? "native" : langs;
}

/**
 * An offline audio overview: the lecture's rule-based summary read aloud by the device's own voice (Web Speech in a
 * browser or webview, the app's speech plugin on the phone), with no model and no download. Play / pause / stop and a
 * speed picker; the text is read in short pieces so a pause or a speed change takes effect within a sentence or two.
 * When the device has no voice for the text's language it says so instead of staying silent. Wraps its text
 * (`dir="auto"`, min-width 0) so nothing leaves its box on a 390 px phone.
 * @param summary the lecture summary (bullets are fine)
 */
export function StudyAudioOverview({ summary }: { summary: string }) {
  const chunks = useMemo(() => speechChunks(overviewScript(summary)), [summary]);
  const [at, setAt] = useState(0);
  const [state, setState] = useState<"idle" | "playing" | "paused">("idle");
  const [rate, setRate] = useSpeed();
  const run = useRef(0);
  const voices = useVoiceLangs();
  const hebrew = /[֐-׿]/.test(summary);
  const noVoice = voices !== "native" && !hasVoiceFor(voices, hebrew);

  /** Says piece `i` and goes on to the next; a newer call (pause, stop, speed) makes an older one stop quietly. */
  const play = (i: number, r = rate) => {
    const token = ++run.current;
    const next = (k: number) => {
      if (token !== run.current) return;
      if (k >= chunks.length) {
        setAt(0);
        return setState("idle");
      }
      setAt(k);
      void speak(chunks[k]!, () => next(k + 1), r, 0, false, true);
    };
    setState("playing");
    next(i);
  };
  const halt = (to: "idle" | "paused") => {
    run.current++;
    stopSpeaking();
    if (to === "idle") setAt(0);
    setState(to);
  };
  // Stop the voice when the page goes away or the summary changes.
  useEffect(() => () => { run.current++; stopSpeaking(); }, [summary]);
  // A new speed takes hold at the start of the piece being said.
  const changeRate = (r: number) => {
    setRate(r);
    if (state === "playing") play(at, r);
  };

  if (!chunks.length) return null;
  return (
    <section className="study-audio-overview" aria-label={L("סקירה קולית לא מקוונת", "Offline audio overview")}>
      <h3>{L("סקירה קולית (בלי מודל)", "Audio overview (no model)")}</h3>
      <p className="muted small" dir="auto">{L("הסיכום מוקרא בקול של המכשיר. בלי מודל ובלי הורדה.", "The summary is read in the device's own voice. No model, no download.")}</p>
      <div className="study-actions">
        {state === "playing"
          ? <Button type="button" variant="primary" onClick={() => halt("paused")}>{L("⏸ השהיה", "⏸ Pause")}</Button>
          : <Button type="button" variant="primary" disabled={noVoice} onClick={() => play(state === "paused" ? at : 0)}>{state === "paused" ? L("▶ המשך", "▶ Resume") : L("▶ השמעה", "▶ Play")}</Button>}
        {state !== "idle" && <Button type="button" onClick={() => halt("idle")}>{L("⏹ עצירה", "⏹ Stop")}</Button>}
        <SpeedSelect rate={rate} onRate={changeRate} />
        <span className="muted small" dir="ltr">{state === "idle" ? "" : `${at + 1} / ${chunks.length}`}</span>
      </div>
      {noVoice && (
        <p className="study-audio-novoice small" role="alert" dir="auto">
          {hebrew
            ? L("אין במכשיר הזה קול עברי. התקינו קול עברי בהגדרות הדיבור של המכשיר (Android: הגדרות, מערכת, שפות, פלט טקסט לדיבור; Windows: הגדרות, זמן ושפה, דיבור) ופתחו את הדף מחדש.", "This device has no Hebrew voice. Install one in the device's speech settings (Android: Settings, System, Languages, Text-to-speech; Windows: Settings, Time & language, Speech) and reopen this page.")
            : L("אין במכשיר הזה קול להקראה. התקינו קול בהגדרות הדיבור של המכשיר ופתחו את הדף מחדש.", "This device has no voice installed. Install one in the device's speech settings and reopen this page.")}
        </p>
      )}
      {state !== "idle" && chunks[at] && <p className="study-audio-now" dir="auto">{chunks[at]}</p>}
    </section>
  );
}
