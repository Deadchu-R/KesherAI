import { useEffect, useState } from "react";
import { api, withToken } from "./api";
import { getLocale, he$, t } from "./i18n";
import { toast } from "./library";
import { Select } from "./ui/Select";
import { LineIcon } from "./ui/Glyph";
import { startPolling } from "./poll";

const VOICE_KEY = "kesher-tts-voice"; // "system:<voiceURI>" | "cloud:openai:<voice>" | ""
// A new key (0.5.47): reading aloud by itself starts off for everyone; turn it on in Settings → Accessibility.
const AUTO_KEY = "kesher-tts-auto-v2";

const read = (k: string) => {
  try {
    return localStorage.getItem(k) ?? "";
  } catch {
    return "";
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    // not remembered; fine
  }
};

/** Text without code blocks, links and markdown, as it should be heard. */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, getLocale() === "he" ? " (קוד) " : " (code) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[#*_>|~]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 6000);
}

let current: { stop: () => void } | null = null;
/** Changes every time reading starts or stops, so a voice that was still loading does not start after Stop. */
let gen = 0;
let loading: AbortController | null = null;
const speakingListeners = new Set<(on: boolean) => void>();
let speakingNow = false;
const setSpeaking = (on: boolean) => {
  speakingNow = on;
  for (const l of speakingListeners) l(on);
};

/** @returns Whether something is being read aloud (or getting ready to be). */
export function useSpeaking(): boolean {
  const [on, setOn] = useState(speakingNow);
  useEffect(() => {
    speakingListeners.add(setOn);
    return () => void speakingListeners.delete(setOn);
  }, []);
  return on;
}

/** The Android app's own voice (the page's speechSynthesis has no voices inside the app). */
type NativeVoice = {
  speak(o: { text: string; language?: string }): Promise<{ id?: string }>;
  stopSpeaking(): Promise<void>;
  addListener(event: "spoken", cb: (e: { id?: string }) => void): Promise<{ remove: () => void }> | { remove: () => void };
};
const nativeVoice = (): NativeVoice | undefined => (window as unknown as { Capacitor?: { Plugins?: { KesherSpeech?: NativeVoice } } }).Capacitor?.Plugins?.KesherSpeech;

/** A two-host talk being played (each line its own speak); stopping from outside ends it. */
let dialog = 0;

const OPENAI_VOICES = ["onyx", "nova", "echo", "shimmer"];
// Kokoro's speaker ids: Michael (a man) for the second host, or Heart (a woman) when she chose a man.
const LOCAL_VOICES = ["16", "3"];
/** Another voice from the list than the one she chose (the second host). */
const otherVoice = (mine: string, list: string[]) => list.find((v) => v !== mine) ?? mine;

/**
 * Plays a talk between two hosts line by line, each host in its own voice (design Podcast). Stop (or any other
 * reading) ends it; `done` is called at the end or when stopped.
 *
 * @param lines - The talk's lines.
 * @param done - Called once at the end.
 * @param rate - The speed (0.25–4).
 * @param from - The line to start at.
 * @param onLine - Told each line as it starts (to show it).
 */
export function speakDialog(lines: Array<{ host: 0 | 1; text: string }>, done?: () => void, rate = 1, from = 0, onLine?: (i: number) => void): void {
  stopSpeaking();
  const mine = dialog;
  const next = (i: number) => {
    if (mine !== dialog || i >= lines.length) {
      done?.();
      return;
    }
    onLine?.(i);
    void speak(lines[i]!.text, () => next(i + 1), rate, lines[i]!.host, true);
  };
  next(from);
}

/** Stops whatever is being read aloud (and a two-host talk). */
export function stopSpeaking(): void {
  dialog++;
  stopNow();
}

/** The audio element currently playing TTS (for volume ducking on barge-in). */
let currentAudio: HTMLAudioElement | null = null;
/** The system speechSynthesis utterance currently playing (for volume ducking). */
let currentUtterance: SpeechSynthesisUtterance | null = null;
/** Whether TTS is currently ducked (volume lowered for barge-in stage 1). */
let ttsDucked = false;

/**
 * Stage 1 barge-in: lower TTS volume at once so the user hears themselves over speakerphone echo.
 * Must complete within {@link VOICE_TARGETS.bargeInDuck} ms of speech onset. Does not stop playback.
 */
export function duckTts(): void {
  if (ttsDucked) return;
  ttsDucked = true;
  if (currentAudio) currentAudio.volume = 0.15;
  if (currentUtterance) currentUtterance.volume = 0.15;
}

/**
 * Restore TTS volume after a false barge-in (backchannel) or when speaking ends normally.
 */
export function unduckTts(): void {
  if (!ttsDucked) return;
  ttsDucked = false;
  if (currentAudio) currentAudio.volume = 1;
  if (currentUtterance) currentUtterance.volume = 1;
}

/** Stops the voice now, keeping a two-host talk going (its next line starts after). */
function stopNow(): void {
  gen++;
  loading?.abort();
  loading = null;
  const c = current;
  current = null;
  c?.stop();
  if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
  void nativeVoice()?.stopSpeaking().catch(() => undefined);
  setSpeaking(false);
}

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The Hebrew voice chosen in Settings (the server keeps it, so the phone and the PC agree), read at most once a minute. */
let hebrewEngine: { engine: string; at: number } | undefined;
async function hebrewVoice(): Promise<string> {
  if (hebrewEngine && Date.now() - hebrewEngine.at < 60_000) return hebrewEngine.engine;
  const r = await api<{ engine: string }>("/api/speech/tts/hebrew").catch(() => undefined);
  hebrewEngine = { engine: r?.engine ?? "system", at: Date.now() };
  return hebrewEngine.engine;
}
/** When the "Hebrew voice did not answer" note was last shown (once in a few minutes, not every sentence of voice mode). */
let hebrewNoteAt = 0;

/**
 * Reads text aloud: with a cloud voice (OpenAI, through the server) when
 * chosen, otherwise with the computer's own voices (no download; Windows and
 * macOS include Hebrew voices).
 *
 * @param text - What to say.
 * @param onEnd - Called when it finishes or stops.
 * @param rate - The speed (0.25–4; the lecture video and audio overview pass their player's).
 * @param host - In a two-host talk, the second host gets another voice (or, with one voice, a higher pitch).
 */
export async function speak(text: string, done?: () => void, rate = 1, host: 0 | 1 = 0, inner = false): Promise<void> {
  if (inner) stopNow();
  else stopSpeaking();
  const say = speakable(text);
  if (!say) return done?.();
  const my = ++gen;
  const stale = () => my !== gen;
  loading = new AbortController();
  const signal = loading.signal;
  let ended = false;
  const onEnd = () => {
    if (ended) return;
    ended = true;
    if (!stale()) setSpeaking(false);
    done?.();
  };
  setSpeaking(true);
  // Stop pressed while the voice was still loading: end here.
  const playAudio = async (res: Response) => {
    const blob = await res.blob();
    if (stale()) return onEnd();
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
          // The player's speed (0.25×–4×) where the caller has one (the lecture video and audio overview).
          audio.playbackRate = rate;
          currentAudio = audio;
          if (ttsDucked) audio.volume = 0.15;
          current = { stop: () => { currentAudio = null; audio.pause(); URL.revokeObjectURL(url); onEnd(); } };
          audio.onended = () => { currentAudio = null; URL.revokeObjectURL(url); current = null; onEnd(); };
          await audio.play().catch(() => onEnd());
  };
  const voice = read(VOICE_KEY);
  // Hebrew with a Hebrew voice on this computer chosen (Settings › Speech: F5-TTS Hebrew): it reads, here and on the
  // phone (the audio comes from the computer). When it cannot, the system's voice reads and a short note says why.
  if (/[֐-׿]/.test(say) && (await hebrewVoice()) === "f5") {
    const res = await fetch(withToken("/api/speech/tts"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: say, provider: "hebrew" }), signal }).catch(() => undefined);
    if (stale()) return onEnd();
    if (res?.ok) return playAudio(res);
    const why = res ? ((await res.json().catch(() => ({}))) as { error?: string; code?: string }) : { error: L("אין חיבור למחשב", "No connection to the computer") };
    if (why.code !== "off" && Date.now() - hebrewNoteAt > 3 * 60_000) {
      hebrewNoteAt = Date.now();
      toast(L(`הקול העברי (F5-TTS) לא ענה, מקריא בקול של המערכת. ${why.error ?? ""}`, `The Hebrew voice (F5-TTS) did not answer; reading with the system's voice. ${why.error ?? ""}`).trim());
    }
    if (why.code === "off") hebrewEngine = { engine: "system", at: Date.now() };
  }
  // The natural voice on this computer (Kokoro) speaks English; Hebrew goes to the system's voice.
  if (voice.startsWith("local:") && !/[֐-׿]/.test(say)) {
    const res = await fetch(withToken("/api/speech/tts"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: say, provider: "local", voice: host ? otherVoice(voice.slice(6), LOCAL_VOICES) : voice.slice(6) }), signal }).catch(() => undefined);
    if (stale()) return onEnd();
    if (res?.ok) return playAudio(res);
  }
  if (voice.startsWith("cloud:")) {
    const [, provider, name] = voice.split(":");
    const res = await fetch(withToken("/api/speech/tts"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: say, provider, voice: host && provider === "openai" ? otherVoice(name ?? "", OPENAI_VOICES) : name }), signal }).catch(() => undefined);
    if (stale()) return onEnd();
    if (res?.ok) return playAudio(res);
    // Fall back to the computer's voice if the cloud fails.
  }
  const nv = nativeVoice();
  if (nv) {
    let done = false;
    const said: { id?: string } = {};
    const finish = () => {
      if (done) return;
      done = true;
      current = null;
      void Promise.resolve(sub).then((x) => x.remove());
      onEnd();
    };
    const sub = nv.addListener("spoken", (e) => {
      if (!said.id || !e.id || e.id === said.id) finish();
    });
    current = { stop: () => { void nv.stopSpeaking(); finish(); } };
    said.id = (await nv.speak({ text: say, language: /[֐-׿]/.test(say) ? "he-IL" : "en-US" }).catch(() => ({ id: undefined }))).id;
    return;
  }
  if (typeof speechSynthesis === "undefined" || typeof SpeechSynthesisUtterance === "undefined") return onEnd();
  const u = new SpeechSynthesisUtterance(say);
  u.rate = Math.max(0.25, Math.min(4, rate));
  const voices = speechSynthesis.getVoices();
  const chosen = voice.startsWith("system:") ? voices.find((v) => v.voiceURI === voice.slice(7)) : undefined;
  const hebrew = /[֐-׿]/.test(say);
  u.voice = chosen ?? voices.find((v) => (hebrew ? /^he|^iw/i.test(v.lang) : v.lang.startsWith(getLocale() === "he" ? "en" : "en"))) ?? null;
  // The second host: another voice in the same language when there is one, else the same voice a little higher.
  if (host) {
    const lang = (u.voice?.lang ?? (hebrew ? "he" : "en")).slice(0, 2).toLowerCase();
    const other = voices.find((v) => v !== u.voice && v.lang.slice(0, 2).toLowerCase().replace("iw", "he") === lang.replace("iw", "he"));
    if (other) u.voice = other;
    else u.pitch = 1.45;
  } else u.pitch = 0.95;
  u.lang = u.voice?.lang ?? (hebrew ? "he-IL" : "en-US");
  currentUtterance = u;
      if (ttsDucked) u.volume = 0.15;
      u.onend = () => { currentUtterance = null; current = null; onEnd(); };
      u.onerror = () => { currentUtterance = null; current = null; onEnd(); };
      current = { stop: () => { currentUtterance = null; speechSynthesis.cancel(); onEnd(); } };
      speechSynthesis.speak(u);
}

/**
 * A Stop button that shows while anything is read aloud (an answer, the
 * automatic reading, voice mode), on every page. Esc stops it too.
 */
export function StopSpeakingBar() {
  const on = useSpeaking();
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && stopSpeaking();
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [on]);
  if (!on) return null;
  return (
    <button type="button" className="stop-speaking" onClick={stopSpeaking} aria-label={t("ttsStop")}>
      <span aria-hidden="true">■</span> {t("ttsStop")}
    </button>
  );
}

/** Whether answers are read aloud as they arrive. */
export const autoSpeak = (): boolean => read(AUTO_KEY) === "1";

/**
 * 🔊 under an answer: read it aloud, or stop.
 *
 * @param props.text - The answer.
 */
export function SpeakButton({ text }: { text: string }) {
  const [on, setOn] = useState(false);
  return (
    <button
      type="button"
      className={`say-btn${on ? " on" : ""}`}
      aria-pressed={on}
      title={on ? t("ttsStop") : t("ttsRead")}
      aria-label={on ? t("ttsStop") : t("ttsRead")}
      onClick={() => {
        if (on) {
          stopSpeaking();
          setOn(false);
        } else {
          setOn(true);
          void speak(text, () => setOn(false));
        }
      }}
    >
      <LineIcon name={on ? "stop" : "speaker"} size={15} />
    </button>
  );
}

/** Settings → Speech, reading aloud: the voice, and reading answers automatically. */
export function VoicePicker({ clouds }: { clouds: string[] }) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voice, setVoice] = useState(read(VOICE_KEY));
  useEffect(() => {
    // Inside the Android app the page has no speechSynthesis (the phone's own voice is used instead).
    if (typeof speechSynthesis === "undefined") return;
    const load = () => setVoices(speechSynthesis.getVoices());
    load();
    speechSynthesis.addEventListener("voiceschanged", load);
    return () => speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);
  const [local, setLocal] = useState<{ ready: boolean; busy: boolean; sizeMb: number; voices: Array<{ id: number; name: string }> } | null>(null);
  const loadLocal = () => void fetch(withToken("/api/speech/tts/local")).then((r) => (r.ok ? r.json() : null)).then(setLocal, () => undefined);
  useEffect(loadLocal, []);
  useEffect(() => {
    if (!local?.busy) return;
    const id = startPolling(loadLocal, 3000, { whenHidden: "pause", skipFirst: true });
    return id;
  }, [local?.busy]);
  const sorted = [...voices].sort((a, b) => Number(/^he|^iw/i.test(b.lang)) - Number(/^he|^iw/i.test(a.lang)) || a.lang.localeCompare(b.lang));
  return (
    <>
      <label className="stack">
        <span>{t("ttsVoice")}</span>
        <Select value={voice} onChange={(e) => { setVoice(e.target.value); write(VOICE_KEY, e.target.value); }}>
          <option value="">{t("ttsVoiceAuto")}</option>
          {local?.ready && local.voices.map((v) => <option key={v.id} value={`local:${v.id}`}>{t("ttsLocal")} · {v.name}</option>)}
          {clouds.includes("openai") && ["alloy", "nova", "shimmer", "echo", "onyx", "sage"].map((v) => <option key={v} value={`cloud:openai:${v}`}>OpenAI · {v}</option>)}
          {sorted.map((v) => <option key={v.voiceURI} value={`system:${v.voiceURI}`}>{v.name} ({v.lang})</option>)}
        </Select>
      </label>
      {voices.length > 0 && !voices.some((v) => /^he|^iw/i.test(v.lang)) && <p className="muted small">{t("ttsNoHebrew")}</p>}
      {local && !local.ready && (
        <p className="row small">
          <span className="grow muted">{local.busy ? t("ttsLocalPreparing") : t("ttsLocalOffer", { mb: local.sizeMb })}</span>
          {!local.busy && <button type="button" onClick={() => void fetch(withToken("/api/speech/tts/local/setup"), { method: "POST" }).then(() => setLocal({ ...local, busy: true }))}>{t("micDownload")}</button>}
        </p>
      )}
      <button type="button" onClick={() => void speak(getLocale() === "he" ? "שלום, ככה אני נשמע." : "Hello, this is how I sound.")}>{t("ttsTry")}</button>
    </>
  );
}

/** What the server says about the Hebrew voice (routes/speech.ts GET /api/speech/tts/hebrew). */
interface HebrewInfo {
  engine: "system" | "f5" | "zonos";
  f5: { installed: boolean; phase?: string; message?: string; model?: string; loaded: boolean; sizeGb: number };
  zonos: { found: string[]; supported: boolean; note: { he: string; en: string } };
}

/**
 * Settings → Speech, the Hebrew voice: who reads Hebrew aloud (🔊 and voice mode). The system's voice, or F5-TTS
 * Hebrew on this computer ("Set it up" installs it once, after a tap); Zonos is listed but cannot run on Windows yet.
 * Works the same from the phone: the choice and the setup are the computer's.
 */
export function HebrewVoicePicker() {
  const [info, setInfo] = useState<HebrewInfo | null>(null);
  const load = () => void api<HebrewInfo>("/api/speech/tts/hebrew").then((i) => { setInfo(i); hebrewEngine = { engine: i.engine, at: Date.now() }; }, () => undefined);
  useEffect(load, []);
  const busy = info?.f5.phase === "installing";
  useEffect(() => {
    if (!busy) return;
    const id = startPolling(load, 4000, { whenHidden: "pause", skipFirst: true });
    return id;
  }, [busy]);
  if (!info) return null;
  const he = getLocale() === "he";
  const choose = (engine: string) => void api("/api/speech/tts/hebrew", { method: "PUT", body: { engine } }).then(load, (e: Error) => toast(e.message));
  const setUp = () => void api("/api/speech/tts/hebrew/setup", { method: "POST" }).then(() => { toast(L("ההתקנה התחילה. הקול העברי ייבחר כשתסתיים.", "Setup started. The Hebrew voice is chosen when it is done.")); load(); }, (e: Error) => toast(e.message));
  const f5 = info.f5;
  return (
    <div className="stack hebrew-voice">
      <label className="stack">
        <span>{L("קול לעברית", "Hebrew voice")}</span>
        <Select value={info.engine} onChange={(e) => choose(e.target.value)}>
          <option value="system">{L("הקול של המערכת (או של הטלפון)", "The system's voice (or the phone's)")}</option>
          <option value="f5" disabled={!f5.installed}>F5-TTS Hebrew{f5.installed ? "" : L(" (צריך התקנה)", " (needs setup)")}</option>
          <option value="zonos" disabled>Zonos Hebrew{L(" (לא נתמך עדיין)", " (not supported yet)")}</option>
        </Select>
      </label>
      <p className="muted small">
        {L("Kokoro מקריא אנגלית בלבד. ", "Kokoro reads English only. ")}
        {f5.model ? <>{L("נמצא במחשב: ", "On this computer: ")}<span dir="ltr" style={{ overflowWrap: "anywhere" }}>{f5.model}</span>. </> : null}
        {f5.loaded ? L("טעון ומוכן.", "Loaded and ready.") : ""}
      </p>
      {!f5.installed && (
        <p className="row small" style={{ flexWrap: "wrap", gap: 6 }}>
          <span className="grow muted">
            {busy ? (f5.message ?? L("מתקין…", "Setting up…")) : L(`קול עברי טבעי שרץ על המחשב (F5-TTS, כרטיס NVIDIA מומלץ). הורדה חד-פעמית של כ-${f5.sizeGb} GB.`, `A natural Hebrew voice that runs on this computer (F5-TTS; an NVIDIA card is best). A one-time download of about ${f5.sizeGb} GB.`)}
          </span>
          {!busy && <button type="button" className="small" onClick={setUp}>{L("הגדר", "Set it up")}</button>}
        </p>
      )}
      {f5.phase === "error" && f5.message && <p className="error small" style={{ overflowWrap: "anywhere" }}>{f5.message}</p>}
      {info.zonos.found.length > 0 && <p className="muted small">Zonos: {he ? he$(info.zonos.note.he) : info.zonos.note.en}</p>}
      {info.engine === "f5" && <button type="button" onClick={() => void speak("שלום, ככה נשמע הקול העברי שלי.")}>{L("נסה את הקול העברי", "Try the Hebrew voice")}</button>}
    </div>
  );
}

/** Settings → Accessibility: reading answers aloud by itself (off unless turned on here). */
export function AccessibilitySection() {
  const [auto, setAuto] = useState(autoSpeak());
  return (
    <section className="card stack">
      <h2>{t("a11yTitle")}</h2>
      <label className="row tts-auto">
        <input type="checkbox" checked={auto} onChange={(e) => { setAuto(e.target.checked); write(AUTO_KEY, e.target.checked ? "1" : "0"); }} />
        <span>{t("ttsAuto")}</span>
      </label>
      <p className="muted small">{t("a11yAutoHint")}</p>
    </section>
  );
}
