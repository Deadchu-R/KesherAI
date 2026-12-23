/**
 * Recording for a plugin page. A plugin's frame is sandboxed without an origin, so it cannot open the microphone
 * itself; the app records and hands the sound over through the `window.kesher` bridge.
 *
 * Rules this file keeps (docs/PLUGINS.md → "Recording"):
 * - Only a plugin that declares `"uses": ["microphone"]` gets anything.
 * - Asking only puts up the app's own bar. The microphone opens on a press of the app's Start button, which the
 *   plugin's page cannot press; it asks again for every take.
 * - The bar stays while the microphone is open, outside the plugin's frame, with Stop and Discard.
 * - Nothing reaches the plugin while recording: the take is handed over whole, when it ends, and not at all when the
 *   user discards it or the frame goes away.
 *
 * No DOM here: the capture is injected, so it is tested in node.
 */

/** An open microphone. */
export interface MicCapture {
  /** The sample rate of the blocks. */
  sampleRate: number;
  /** Lets go of the microphone. */
  close(): void;
}

/** Opens the microphone and gives every block of samples to `onBlock`; `onEnd` when the device goes away. */
export type OpenCapture = (onBlock: (block: Float32Array) => void, onEnd: () => void) => Promise<MicCapture>;

/** What the app's bar shows: waiting for Start, the microphone open (a count-in), or recording. */
export type MicPhase = "asking" | "armed" | "recording";

/** One take, as the plugin gets it. */
export interface MicTake {
  /** Mono samples (Float32). */
  samples: ArrayBuffer;
  sampleRate: number;
}

/** The longest take, in seconds (the sound editor's own limit: what a phone can hold). */
export const MAX_TAKE_SECONDS = 600;
/** The microphone closes when the plugin has not started recording this long after Start. */
export const ARMED_TIMEOUT_MS = 30_000;
/** After the user says no, how long the same frame cannot ask again. */
export const COOLDOWN_MS = 3000;

/** One microphone to offer in the app's bar. */
export interface MicChoice {
  /** The device id, or "" for the system's own choice. */
  id: string;
  /** Its name. */
  label: string;
}

/**
 * The microphones to offer, from `enumerateDevices()`: the system's choice first, then each input once. The browser gives
 * ids and names only after the microphone was allowed once; before that the list holds only the system's choice.
 *
 * @param devices - `MediaDeviceInfo`-like entries.
 * @param words - The first row's name, and a name for an input the browser gives none.
 */
export function micChoices(devices: readonly { kind: string; deviceId: string; label: string }[], words: { system: string; numbered: (n: number) => string }): MicChoice[] {
  const inputs = devices.filter((d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default");
  return [{ id: "", label: words.system }, ...inputs.map((d, i) => ({ id: d.deviceId, label: d.label || words.numbered(i + 1) }))];
}

/**
 * What a take asks for: the raw microphone (no echo cancel, noise suppression or gain riding), from the chosen input when
 * there is one. The id is exact (Chromium ignores a mere wish for one): the caller asks again with "" when it fails, so
 * an unplugged microphone falls back to the usual one.
 *
 * @param deviceId - The saved input's id, or "" for the system's own choice.
 */
export function micConstraints(deviceId: string) {
  return { echoCancellation: false, noiseSuppression: false, autoGainControl: false, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) };
}

/** One recording at a time in the whole app. */
let busy: symbol | null = null;

const stopped = () => new Error("Recording cancelled.");

/**
 * The recording state of one plugin frame.
 *
 * @param openCapture - Opens the microphone (called from the Start press).
 * @param onPhase - Tells the bar what to show; null hides it.
 * @param now - The clock (tests).
 */
export class PluginMic {
  private readonly id = Symbol();
  private phase: MicPhase | null = null;
  private capture: MicCapture | null = null;
  private opening: { resolve: (r: { sampleRate: number }) => void; reject: (e: Error) => void } | null = null;
  private taking: { resolve: (t: MicTake) => void; reject: (e: Error) => void } | null = null;
  private blocks: Float32Array[] = [];
  private got = 0;
  /** When `record` was called, until the first block after it was kept. */
  private since: number | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private refusedAt = -Infinity;
  /** Grows with every end, so a microphone that opens late (after a cancel) is closed at once. */
  private turn = 0;
  /** The turn whose microphone is being opened: a request that was cancelled meanwhile does not hold the next one. */
  private starting: number | null = null;
  /** Which request this is: the bar is drawn anew for each, so its Start waits again. */
  request = 0;

  constructor(private readonly openCapture: OpenCapture, private readonly onPhase: (phase: MicPhase | null) => void, private readonly now: () => number = Date.now) {}

  private set(phase: MicPhase | null): void {
    this.phase = phase;
    this.onPhase(phase);
  }

  /**
   * The plugin asks for the microphone (`mic.open`). Resolves after the user presses the app's Start button.
   *
   * @param allowed - Whether the plugin declared `microphone`.
   * @param active - Whether the user just clicked or typed (the browser's user activation).
   */
  open(allowed: boolean, active: boolean): Promise<{ sampleRate: number }> {
    if (!allowed) return Promise.reject(new Error('This plugin did not ask to use the microphone (add "microphone" to "uses" in kesher-plugin.json).'));
    if (!active) return Promise.reject(new Error("Recording can be asked for only right after a click or a key press."));
    if (busy) return Promise.reject(new Error("The microphone is already in use."));
    if (this.now() - this.refusedAt < COOLDOWN_MS) return Promise.reject(stopped());
    busy = this.id;
    this.request++;
    return new Promise((resolve, reject) => {
      this.opening = { resolve, reject };
      this.set("asking");
    });
  }

  /** The user pressed Start in the app's bar. Only the app calls this: no bridge method reaches it. */
  async allow(): Promise<void> {
    const turn = this.turn;
    if (this.phase !== "asking" || this.starting === turn) return;
    this.starting = turn;
    try {
      const capture = await this.openCapture(
        (block) => this.block(block),
        () => this.stop(),
      );
      if (turn !== this.turn) return capture.close();
      this.capture = capture;
      this.timer = setTimeout(() => this.end(stopped()), ARMED_TIMEOUT_MS);
      this.set("armed");
      this.opening?.resolve({ sampleRate: capture.sampleRate });
      this.opening = null;
    } catch (e) {
      if (turn === this.turn) this.end(e as Error);
    } finally {
      if (this.starting === turn) this.starting = null;
    }
  }

  /**
   * The plugin starts the take (`mic.record`), after its count-in. Resolves with the whole take when it ends.
   *
   * @param onStarted - Called as the samples start to be kept.
   */
  record(onStarted: () => void): Promise<MicTake> {
    if (this.phase !== "armed") return Promise.reject(new Error("The microphone is not open."));
    clearTimeout(this.timer);
    return new Promise((resolve, reject) => {
      this.taking = { resolve, reject };
      this.since = this.now();
      this.set("recording");
      onStarted();
    });
  }

  private block(block: Float32Array): void {
    if (this.phase !== "recording" || !this.capture) return;
    // The first block was filling before `record`: only its end belongs to the take, so the take starts where the plugin
    // was told it did (an overdub and a delay measurement line up on that).
    if (this.since !== null) {
      const late = Math.round(((this.now() - this.since) / 1000) * this.capture.sampleRate);
      block = block.subarray(Math.max(0, block.length - late));
      this.since = null;
    }
    const room = MAX_TAKE_SECONDS * this.capture.sampleRate - this.got;
    this.blocks.push(block.slice(0, room));
    this.got += Math.min(block.length, room);
    if (block.length >= room) this.stop();
  }

  /** Ends and keeps the take (the app's Stop, or `mic.stop`); before recording started it cancels. */
  stop(): void {
    if (this.phase !== "recording" || !this.capture) return this.end();
    const all = new Float32Array(this.got);
    let at = 0;
    for (const b of this.blocks) {
      all.set(b, at);
      at += b.length;
    }
    const taking = this.taking;
    const sampleRate = this.capture.sampleRate;
    this.taking = null;
    this.end(stopped());
    taking?.resolve({ samples: all.buffer, sampleRate });
  }

  /** The user said no, or threw the take away: the plugin gets nothing. */
  discard(): void {
    if (!this.phase) return;
    this.refusedAt = this.now();
    this.end(stopped());
  }

  /** Lets go of everything; whatever the plugin still waits for fails with `error`. Also for a frame that goes away. */
  end(error: Error = stopped()): void {
    if (busy !== this.id) return;
    busy = null;
    this.turn++;
    clearTimeout(this.timer);
    this.capture?.close();
    this.capture = null;
    this.blocks = [];
    this.got = 0;
    this.opening?.reject(error);
    this.taking?.reject(error);
    this.opening = null;
    this.taking = null;
    this.set(null);
  }
}
