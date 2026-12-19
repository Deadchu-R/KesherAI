/**
 * Which local voice says a reply, by device, and how fast its first clause must start.
 *
 * - Desktop (Windows, macOS, Linux): Kokoro-82M, 8-bit ONNX through sherpa-onnx (`packages/core/src/kokoro.ts`).
 * - Phone (Android, iOS): Piper (VITS) ONNX through sherpa-onnx: smaller and fast enough on a phone's CPU.
 *
 * The reply is cut into clauses as it streams ({@link nextSentences} with `firstClause`), so the first clause is
 * synthesized alone; {@link FirstAudioMeter} measures end of utterance (EOU) to the first audio against
 * {@link TTS_FIRST_AUDIO_MS}.
 */

/** The longest wait from the end of the user's words (EOU) to the first audio of the reply, in milliseconds. */
export const TTS_FIRST_AUDIO_MS = 150;

/** A local text-to-speech engine. */
export type TtsBackend = "kokoro" | "piper";

/** Where the voice runs. */
export type TtsPlatform = "windows" | "mac" | "linux" | "android" | "ios";

/** A local voice model (both run as ONNX through sherpa-onnx). */
export interface TtsModel {
  backend: TtsBackend;
  /** The name shown to the user. */
  label: string;
  /** The sherpa-onnx release archive. */
  url: string;
  /** The ONNX file inside the archive's folder. */
  onnx: string;
  /** Download size, about. */
  sizeMb: number;
  /** Samples per second of the audio it makes. */
  sampleRate: number;
}

const RELEASES = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models";

/** The model of each backend. */
export const TTS_MODELS: Record<TtsBackend, TtsModel> = {
  kokoro: { backend: "kokoro", label: "Kokoro-82M", url: `${RELEASES}/kokoro-int8-multi-lang-v1_0.tar.bz2`, onnx: "model.int8.onnx", sizeMb: 130, sampleRate: 24000 },
  piper: { backend: "piper", label: "Piper (Lessac)", url: `${RELEASES}/vits-piper-en_US-lessac-medium.tar.bz2`, onnx: "en_US-lessac-medium.onnx", sizeMb: 64, sampleRate: 22050 },
};

/**
 * The voice for a device: Piper on a phone, Kokoro on a computer.
 *
 * @param platform - Where the voice runs.
 */
export function ttsBackendFor(platform: TtsPlatform): TtsBackend {
  return platform === "android" || platform === "ios" ? "piper" : "kokoro";
}

/**
 * The device, from a browser's or WebView's user agent.
 *
 * @param userAgent - `navigator.userAgent`.
 */
export function ttsPlatformFrom(userAgent: string): TtsPlatform {
  if (/Android/i.test(userAgent)) return "android";
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "ios";
  if (/Mac OS X|Macintosh/i.test(userAgent)) return "mac";
  if (/Windows/i.test(userAgent)) return "windows";
  return "linux";
}

/** One reply's wait from the end of the user's words to its first audio. */
export interface FirstAudio {
  backend: TtsBackend;
  /** Milliseconds from EOU to the first audio. */
  ms: number;
  /** Whether it was within {@link TTS_FIRST_AUDIO_MS}. */
  ok: boolean;
}

/**
 * Measures EOU to first audio, once per reply: call {@link eou} when the user's words end and {@link played} when
 * the first clause starts playing; later clauses of the same reply are not counted.
 */
export class FirstAudioMeter {
  private eouAt: number | undefined;

  /**
   * @param backend - The voice in use.
   * @param now - The clock (milliseconds; `performance.now` in the page).
   */
  constructor(private readonly backend: TtsBackend, private readonly now: () => number = () => Date.now()) {}

  /** The user's words ended: a new reply starts. */
  eou(): void {
    this.eouAt = this.now();
  }

  /** Barge-in or a cancelled reply: nothing to measure. */
  reset(): void {
    this.eouAt = undefined;
  }

  /**
   * Audio started playing.
   *
   * @returns The wait, for the first audio of a reply; undefined for the rest.
   */
  played(): FirstAudio | undefined {
    if (this.eouAt === undefined) return undefined;
    const ms = Math.max(0, Math.round(this.now() - this.eouAt));
    this.eouAt = undefined;
    return { backend: this.backend, ms, ok: ms <= TTS_FIRST_AUDIO_MS };
  }
}
