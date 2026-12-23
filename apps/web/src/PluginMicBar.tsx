// The app's own recording bar for a plugin's microphone request (plugin-mic.ts). It lives in the app's page, in the
// browser's top layer (a manual popover), so the plugin's frame cannot cover, style or press it.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getLocale, he$ } from "./i18n";
import { openMic } from "./mic-access";
import type { MicCapture, MicPhase, OpenCapture } from "./plugin-mic";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** How long Start waits before it can be pressed, so a press meant for the plugin's page cannot land on it. */
const ARM_MS = 800;

/** Opens the microphone for a take: raw mono blocks, nothing played back. Must be called from a press. */
export const openPluginCapture: OpenCapture = async (onBlock, onEnd): Promise<MicCapture> => {
  // Made before the first await: the press's user activation is what lets it run.
  const ctx = new AudioContext();
  let stream: MediaStream | undefined;
  try {
    stream = await openMic({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });
    await ctx.resume();
  } catch (e) {
    stream?.getTracks().forEach((t) => t.stop());
    void ctx.close();
    throw e;
  }
  const source = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  proc.onaudioprocess = (e) => onBlock(e.inputBuffer.getChannelData(0));
  const mute = ctx.createGain();
  mute.gain.value = 0;
  source.connect(proc).connect(mute).connect(ctx.destination);
  stream.getTracks().forEach((t) => t.addEventListener("ended", onEnd));
  const live = stream;
  return {
    sampleRate: ctx.sampleRate,
    close() {
      proc.onaudioprocess = null;
      proc.disconnect();
      source.disconnect();
      mute.disconnect();
      live.getTracks().forEach((t) => t.stop());
      void ctx.close();
    },
  };
};

/**
 * The bar: who asks, Start / Cancel, then the red dot, the time, Stop and Discard.
 *
 * @param props.plugin - The plugin's page title and id, as text.
 * @param props.phase - Where the request stands.
 * @param props.onStart - The user's Start.
 * @param props.onStop - Ends and keeps the take.
 * @param props.onDiscard - Says no, or throws the take away.
 */
export function PluginMicBar({ plugin, phase, onStart, onStop, onDiscard }: { plugin: { id: string; title: string }; phase: MicPhase; onStart: () => void; onStop: () => void; onDiscard: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const el = ref.current;
    // Older browsers have no popover: the fixed position and z-index still keep it over the frame.
    if (el?.showPopover) {
      el.setAttribute("popover", "manual");
      el.showPopover();
    }
    const t = setTimeout(() => setReady(true), ARM_MS);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (phase !== "recording") return;
    const from = Date.now();
    const t = setInterval(() => setSeconds(Math.floor((Date.now() - from) / 1000)), 500);
    return () => clearInterval(t);
  }, [phase]);
  const who = `${plugin.title} (${plugin.id})`;
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return createPortal(
    <div ref={ref} className="plugin-mic-bar" data-phase={phase} role="alertdialog" aria-label={L("הקלטה מהמיקרופון", "Microphone recording")} dir={getLocale() === "he" ? "rtl" : "ltr"}>
      {phase !== "asking" && <span className="plugin-mic-dot" aria-hidden="true" />}
      <span className="plugin-mic-text" role="status">
        {phase === "asking" && L(`התוסף ${who} רוצה להקליט מהמיקרופון. ההקלטה תימסר לו כשהיא נגמרת.`, `The plugin ${who} wants to record from your microphone. It gets the recording when it ends.`)}
        {phase === "armed" && L(`המיקרופון פתוח בשביל ${who}…`, `The microphone is open for ${who}…`)}
        {phase === "recording" && L(`מקליט בשביל ${who}`, `Recording for ${who}`)}
      </span>
      {phase === "recording" && <span className="plugin-mic-time" dir="ltr">{time}</span>}
      <span className="plugin-mic-buttons">
        {phase === "asking" && <button type="button" className="primary plugin-mic-start" disabled={!ready} onClick={onStart}>{L("להתחיל להקליט", "Start recording")}</button>}
        {phase === "recording" && <button type="button" className="primary plugin-mic-stop" onClick={onStop}>⏹ {L("לעצור ולהשתמש", "Stop and use")}</button>}
        <button type="button" className="plugin-mic-discard" onClick={onDiscard}>{phase === "asking" ? L("ביטול", "Cancel") : L("למחוק", "Discard")}</button>
      </span>
    </div>,
    document.body,
  );
}
