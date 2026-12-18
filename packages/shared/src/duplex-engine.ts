/**
 * Full-duplex voice engine core on a single clock (research: "Screen-aware co-pilot", voice steering).
 *
 * One call to {@link DuplexEngine.tick} is one audio frame (10 ms at 16 kHz by default). In that same tick the engine
 * takes the next speaker frame (TTS playback), uses that exact frame as the echo reference, cancels its echo from the
 * microphone frame, runs voice activity detection on the cleaned signal, feeds the local speech-to-text, and on
 * barge-in tears down TTS, the LLM stream and UI clicks. Because playback and capture share one clock there is no
 * drift between the reference and the echo, which is what AEC3-style cancellers need.
 *
 * The parts are pluggable so native models can replace the built-in ones:
 * - {@link EchoCanceller}: NLMS adaptive filter with a Geigel double-talk detector (stand-in for WebRTC AEC3).
 * - {@link VadFn}: speech probability of a frame (the built-in {@link energyVad}; Silero VAD v6 plugs in here).
 * - {@link LocalStt}: local transcriber for streaming partials and the final text (Moonshine / Parakeet plug in here).
 * - TTS (Kokoro / Piper) pushes frames with {@link DuplexEngine.play}; LLM, TTS and clicks register an AbortController
 *   with {@link DuplexEngine.register}.
 */

/** Default framing: 16 kHz mono, 10 ms frames. */
export const DUPLEX_FRAME = { sampleRate: 16000, frameMs: 10, samples: 160 } as const;

/** Most frames between the first speech frame and the teardown of TTS/LLM/clicks (the acceptance bound). */
export const BARGE_IN_MAX_FRAMES = 2;

/** Options of {@link EchoCanceller}. */
export interface EchoCancellerOptions {
  /** Filter length in samples (covers the speaker-to-mic delay plus the room tail). Default 512 (32 ms at 16 kHz). */
  taps?: number;
  /** NLMS step size, 0..1. Default 0.5. */
  mu?: number;
  /** Geigel threshold: near-end talk when |mic| > threshold × max |far| over the filter. Default 0.5. */
  doubleTalk?: number;
  /** Frames adaptation stays frozen after double talk is seen. Default 5. */
  doubleTalkHold?: number;
}

/** Root mean square of a frame. */
export function rms(frame: Float32Array): number {
  let sum = 0;
  for (const v of frame) sum += v * v;
  return frame.length ? Math.sqrt(sum / frame.length) : 0;
}

/**
 * Acoustic echo canceller: an NLMS adaptive filter that models the speaker-to-microphone path from the far-end
 * (speaker) reference and subtracts the estimated echo. Adaptation freezes during double talk so the user's own voice
 * does not corrupt the filter. The filter is kept between turns (the room does not change between sentences).
 */
export class EchoCanceller {
  readonly taps: number;
  private readonly mu: number;
  private readonly dtThreshold: number;
  private readonly dtHoldFrames: number;
  private readonly w: Float64Array;
  /** Far-end history, newest at index `pos`, circular. */
  private readonly hist: Float64Array;
  private pos = 0;
  private energy = 0;
  private hold = 0;
  private micPow = 0;
  private errPow = 0;

  /** @param o tuning, see {@link EchoCancellerOptions}. */
  constructor(o: EchoCancellerOptions = {}) {
    this.taps = o.taps ?? 512;
    this.mu = o.mu ?? 0.5;
    this.dtThreshold = o.doubleTalk ?? 0.5;
    this.dtHoldFrames = o.doubleTalkHold ?? 5;
    this.w = new Float64Array(this.taps);
    this.hist = new Float64Array(this.taps);
  }

  /** True while adaptation is frozen because the near end is talking over the far end. */
  get doubleTalk(): boolean {
    return this.hold > 0;
  }

  /** Echo return loss enhancement in dB (mic power over cleaned power, measured on far-end-only frames). */
  erleDb(): number {
    if (this.errPow <= 0 || this.micPow <= 0) return 0;
    return 10 * Math.log10(this.micPow / this.errPow);
  }

  /**
   * Cancels the echo of `far` (the frame being played now) from `mic` (the frame captured in the same tick).
   * @param mic microphone frame.
   * @param far speaker frame of the same tick (silence when nothing plays); same length as `mic`.
   * @returns the cleaned microphone frame.
   */
  process(mic: Float32Array, far: Float32Array): Float32Array {
    const out = new Float32Array(mic.length);
    const n = this.taps;
    let farPeak = 0;
    for (const v of this.hist) farPeak = Math.max(farPeak, Math.abs(v));
    for (const v of far) farPeak = Math.max(farPeak, Math.abs(v));
    let micPeak = 0;
    for (const v of mic) micPeak = Math.max(micPeak, Math.abs(v));
    const farActive = farPeak > 1e-4;
    if (farActive && micPeak > this.dtThreshold * farPeak) this.hold = this.dtHoldFrames;
    const adapt = farActive && this.hold === 0;

    let mp = 0;
    let ep = 0;
    for (let k = 0; k < mic.length; k++) {
      const x = far[k] ?? 0;
      this.pos = (this.pos + 1) % n;
      const old = this.hist[this.pos]!;
      this.hist[this.pos] = x;
      this.energy += x * x - old * old;
      if (this.energy < 0) this.energy = 0;
      // y = Σ w[i] · x[t-i]
      let y = 0;
      let j = this.pos;
      for (let i = 0; i < n; i++) {
        y += this.w[i]! * this.hist[j]!;
        j = j === 0 ? n - 1 : j - 1;
      }
      const m = mic[k]!;
      const e = m - y;
      out[k] = e;
      mp += m * m;
      ep += e * e;
      if (adapt) {
        const g = (this.mu * e) / (this.energy + 1e-6);
        j = this.pos;
        for (let i = 0; i < n; i++) {
          this.w[i]! += g * this.hist[j]!;
          j = j === 0 ? n - 1 : j - 1;
        }
      }
    }
    if (adapt) {
      // Smoothed powers for the ERLE estimate (far-end-only frames).
      this.micPow = 0.9 * this.micPow + 0.1 * mp;
      this.errPow = 0.9 * this.errPow + 0.1 * ep;
    }
    if (this.hold > 0 && !(farActive && micPeak > this.dtThreshold * farPeak)) this.hold--;
    return out;
  }
}

/** Speech probability (0..1) of one frame. Silero VAD v6 (512-sample windows) plugs in through a buffering adapter. */
export type VadFn = (frame: Float32Array) => number;

/**
 * A simple energy VAD with an adaptive noise floor, the default when no model VAD is loaded.
 * @param o.minRms absolute level below which a frame is never speech (default 0.02, about -34 dBFS).
 * @param o.overFloor how far above the noise floor speech must be (default 3×).
 * @returns a {@link VadFn} with its own state.
 */
export function energyVad(o: { minRms?: number; overFloor?: number } = {}): VadFn {
  const minRms = o.minRms ?? 0.02;
  const overFloor = o.overFloor ?? 3;
  let floor = 0.005;
  return (frame) => {
    const r = rms(frame);
    const speech = r > minRms && r > floor * overFloor;
    // The floor follows quiet frames fast and loud frames slowly.
    floor = speech ? floor * 0.999 + r * 0.001 : floor * 0.95 + r * 0.05;
    return speech ? 1 : 0;
  };
}

/** Local speech to text (Moonshine / Parakeet). Called with all audio of the utterance so far. */
export interface LocalStt {
  /**
   * @param samples the utterance's cleaned audio from its first speech frame.
   * @param final true once the user stopped talking (the text is kept); false for a live partial.
   */
  transcribe(samples: Float32Array, final: boolean): string | Promise<string>;
}

/** What may be torn down on barge-in. */
export type DuplexJob = "tts" | "llm" | "clicks";

/** Events of {@link DuplexEngine}. */
export interface DuplexEvents {
  /** The user started talking (utterance `id`). */
  onSpeechStart?: (id: number, frame: number) => void;
  /** A streaming partial transcript of the open utterance. */
  onPartial?: (text: string, id: number) => void;
  /** The final transcript after the user stopped. */
  onFinal?: (text: string, id: number) => void;
  /** Barge-in: TTS was cut and the registered jobs were aborted; `latency` is frames since the first speech frame. */
  onBargeIn?: (o: { frame: number; latency: number; aborted: DuplexJob[] }) => void;
}

/** Options of {@link DuplexEngine}. */
export interface DuplexEngineOptions extends DuplexEvents {
  /** Samples per frame (default {@link DUPLEX_FRAME}.samples). */
  frameSamples?: number;
  aec?: EchoCanceller;
  vad?: VadFn;
  stt?: LocalStt;
  /** Speech probability that counts as speech. Default 0.5. */
  vadThreshold?: number;
  /** Consecutive speech frames that start an utterance (and a barge-in). Default 2, at most {@link BARGE_IN_MAX_FRAMES}. */
  onsetFrames?: number;
  /** Quiet frames that end an utterance. Default 30 (300 ms). */
  hangFrames?: number;
  /** Frames between partial transcripts. Default 30 (300 ms). */
  partialEvery?: number;
  /** While TTS plays, barge-in needs at least this ERLE, so unconverged echo is not taken for speech. Default 10 dB. */
  minErleDb?: number;
}

/**
 * The single-clock duplex engine. The caller (audio callback, worklet or native bridge) calls {@link tick} once per
 * frame with the captured microphone frame and plays the returned speaker frame.
 */
export class DuplexEngine {
  readonly frameSamples: number;
  readonly aec: EchoCanceller;
  private readonly vad: VadFn;
  private readonly stt?: LocalStt;
  private readonly o: DuplexEngineOptions;
  private readonly onset: number;
  private readonly playQ: Float32Array[] = [];
  private readonly jobs = new Map<DuplexJob, Set<AbortController>>();
  private frameNo = 0;
  private speechRun = 0;
  private quietRun = 0;
  private inSpeech = false;
  private utterance = 0;
  private utterFrames: Float32Array[] = [];
  private sinceStart = 0;
  private partialBusy = false;
  private lastPartial = "";

  /** @param o parts, tuning and events, see {@link DuplexEngineOptions}. */
  constructor(o: DuplexEngineOptions = {}) {
    this.o = o;
    this.frameSamples = o.frameSamples ?? DUPLEX_FRAME.samples;
    this.aec = o.aec ?? new EchoCanceller();
    this.vad = o.vad ?? energyVad();
    this.stt = o.stt;
    this.onset = Math.max(1, Math.min(o.onsetFrames ?? 2, BARGE_IN_MAX_FRAMES));
  }

  /** The current frame number of the clock. */
  get frame(): number {
    return this.frameNo;
  }

  /** True while TTS frames wait to be played. */
  get playing(): boolean {
    return this.playQ.length > 0;
  }

  /** True while the user is talking. */
  get speaking(): boolean {
    return this.inSpeech;
  }

  /**
   * Queues TTS audio (any length; it is cut into frames).
   * @param samples mono samples at the engine's rate.
   */
  play(samples: Float32Array): void {
    const n = this.frameSamples;
    for (let i = 0; i < samples.length; i += n) {
      const f = new Float32Array(n);
      f.set(samples.subarray(i, Math.min(i + n, samples.length)));
      this.playQ.push(f);
    }
  }

  /**
   * Registers a job that barge-in must stop (the LLM stream, a TTS synthesis, a UI click sound).
   * @param kind which job it is.
   * @param ctrl its AbortController; it is dropped once aborted.
   * @returns a function that unregisters it (call when the job ends on its own).
   */
  register(kind: DuplexJob, ctrl: AbortController): () => void {
    let set = this.jobs.get(kind);
    if (!set) this.jobs.set(kind, (set = new Set()));
    set.add(ctrl);
    return () => set.delete(ctrl);
  }

  /** Stops everything now: clears playback and aborts every registered job. Returns the kinds that were stopped. */
  stopAll(): DuplexJob[] {
    const aborted: DuplexJob[] = [];
    if (this.playQ.length) {
      this.playQ.length = 0;
      aborted.push("tts");
    }
    for (const [kind, set] of this.jobs) {
      if (!set.size) continue;
      for (const c of set) c.abort();
      set.clear();
      if (!aborted.includes(kind)) aborted.push(kind);
    }
    return aborted;
  }

  private busy(): boolean {
    if (this.playQ.length) return true;
    for (const set of this.jobs.values()) if (set.size) return true;
    return false;
  }

  /**
   * One clock tick.
   * @param mic the microphone frame captured during this tick.
   * @returns `out`: the speaker frame to play now (silence when nothing plays); `clean`: the echo-cancelled mic frame.
   */
  tick(mic: Float32Array): { out: Float32Array; clean: Float32Array } {
    const out = this.playQ.shift() ?? new Float32Array(this.frameSamples);
    const wasPlaying = rms(out) > 0;
    const clean = this.aec.process(mic, out);
    const p = this.vad(clean);
    const speech = p >= (this.o.vadThreshold ?? 0.5);
    const frame = this.frameNo++;

    if (speech) {
      this.speechRun++;
      this.quietRun = 0;
    } else {
      this.quietRun++;
      if (!this.inSpeech) this.speechRun = 0;
    }

    if (!this.inSpeech) {
      if (speech) this.utterFrames.push(clean);
      else this.utterFrames = [];
      const trusted = !wasPlaying || this.aec.erleDb() >= (this.o.minErleDb ?? 10) || this.aec.doubleTalk;
      if (this.speechRun >= this.onset && trusted) {
        const latency = this.speechRun - 1;
        if (this.busy()) {
          const aborted = this.stopAll();
          this.o.onBargeIn?.({ frame, latency, aborted });
        }
        this.inSpeech = true;
        this.utterance++;
        this.sinceStart = 0;
        this.lastPartial = "";
        this.o.onSpeechStart?.(this.utterance, frame - latency);
      } else if (this.speechRun >= this.onset) {
        // Not trusted yet (echo canceller still converging): keep only the newest onset window.
        this.utterFrames = this.utterFrames.slice(-this.onset);
        this.speechRun = this.onset - 1;
      }
      return { out, clean };
    }

    this.utterFrames.push(clean);
    this.sinceStart++;
    if (this.quietRun >= (this.o.hangFrames ?? 30)) {
      this.inSpeech = false;
      this.speechRun = 0;
      this.finish(this.utterance, this.utterFrames);
      this.utterFrames = [];
    } else if (this.stt && !this.partialBusy && this.sinceStart % (this.o.partialEvery ?? 30) === 0) {
      this.partial(this.utterance, this.utterFrames.slice());
    }
    return { out, clean };
  }

  private partial(id: number, frames: Float32Array[]): void {
    this.partialBusy = true;
    void Promise.resolve(this.stt!.transcribe(concat(frames), false))
      .then((text) => {
        if (id === this.utterance && this.inSpeech && text && text !== this.lastPartial) {
          this.lastPartial = text;
          this.o.onPartial?.(text, id);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        this.partialBusy = false;
      });
  }

  private finish(id: number, frames: Float32Array[]): void {
    if (!this.stt) return;
    void Promise.resolve(this.stt.transcribe(concat(frames), true))
      .then((text) => this.o.onFinal?.(text, id))
      .catch(() => undefined);
  }
}

/**
 * Joins frames into one buffer.
 * @param frames the frames, in order.
 */
export function concat(frames: Float32Array[]): Float32Array {
  let len = 0;
  for (const f of frames) len += f.length;
  const out = new Float32Array(len);
  let at = 0;
  for (const f of frames) {
    out.set(f, at);
    at += f.length;
  }
  return out;
}
