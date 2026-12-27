// The app's own recording bar for a plugin's microphone request (plugin-mic.ts). It lives in the app's page, in the
// browser's top layer (a manual popover), so the plugin's frame cannot cover, style or press it.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getLocale, he$ } from "./i18n";
import { openMic } from "./mic-access";
import { micChoices, micConstraints, type MicCapture, type MicChoice, type MicPhase, type OpenCapture } from "./plugin-mic";
import { Button } from "./ui/Button";
import { Select } from "./ui/Select";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** How long Start waits before it can be pressed, so a press meant for the plugin's page cannot land on it. */
const ARM_MS = 800;

/** The chosen input, kept on this device by the app; a plugin never sees it. */
const MIC_KEY = "kesher.pluginMic.deviceId";
const savedMic = () => {
  try {
    return localStorage.getItem(MIC_KEY) ?? "";
  } catch {
    return "";
  }
};

/** The chosen microphone; when it is gone (unplugged), the system's one. */
async function openChosen(): Promise<MediaStream> {
  const id = savedMic();
  try {
    return await openMic(micConstraints(id));
  } catch (e) {
    if (!id) throw e;
    return openMic(micConstraints(""));
  }
}

/** Opens the microphone for a take: raw mono blocks, nothing played back. Must be called from a press. */
export const openPluginCapture: OpenCapture = async (onBlock, onEnd): Promise<MicCapture> => {
  // Made before the first await: the press's user activation is what lets it run.
  const ctx = new AudioContext();
  let stream: MediaStream | undefined;
  try {
    stream = await openChosen();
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
  const [mics, setMics] = useState<MicChoice[]>([]);
  const [micId, setMicId] = useState(savedMic);
  // Listing opens nothing: names appear once the microphone was allowed before.
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    const list = () => void media.enumerateDevices().then((d) => setMics(micChoices(d, { system: L("המיקרופון של המערכת", "The system's microphone"), numbered: (n) => L(`מיקרופון ${n}`, `Microphone ${n}`) })), () => {});
    list();
    media.addEventListener?.("devicechange", list);
    return () => media.removeEventListener?.("devicechange", list);
  }, []);
  const pick = (id: string) => {
    setMicId(id);
    try {
      localStorage.setItem(MIC_KEY, id);
    } catch {
      // Private mode: the system's choice records.
    }
  };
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
      {phase === "asking" && mics.length > 1 && (
        <Select className="plugin-mic-pick ksel-field" aria-label={L("איזה מיקרופון", "Which microphone")} value={mics.some((m) => m.id === micId) ? micId : ""} onChange={(e) => pick(e.target.value)}>
          {mics.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </Select>
      )}
      <span className="plugin-mic-buttons">
        {phase === "asking" && <Button variant="primary" type="button" className="plugin-mic-start" disabled={!ready} onClick={onStart}>{L("להתחיל להקליט", "Start recording")}</Button>}
        {phase === "recording" && <Button variant="primary" type="button" className="plugin-mic-stop" onClick={onStop}>⏹ {L("לעצור ולהשתמש", "Stop and use")}</Button>}
        <Button type="button" className="plugin-mic-discard" onClick={onDiscard}>{phase === "asking" ? L("ביטול", "Cancel") : L("למחוק", "Discard")}</Button>
      </span>
    </div>,
    document.body,
  );
}
