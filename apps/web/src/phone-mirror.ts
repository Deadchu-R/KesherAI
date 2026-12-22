/**
 * The phone mirror canvas: the Android screen, sent by a scrcpy-style server
 * over USB/ADB as H.264, decoded at 60 fps.
 *
 * How others do it: scrcpy decodes with FFmpeg in its own window; web
 * clients (ya-webadb's Tango, ws-scrcpy) decode with WebCodecs and, when the
 * browser has none, with a software decoder. KesherAI does the same:
 * WebCodecs first (hardware, low latency), and the host's Rust FFmpeg
 * decoder where WebCodecs is missing or cannot play H.264, which is the case
 * on Linux WebKitGTK webviews. When the decoder breaks (a rotation, a bad
 * packet, a GPU reset) the client asks the phone for RESET_VIDEO: the phone
 * restarts its encoder and sends a fresh config and keyframe, so the picture
 * comes back without reconnecting.
 *
 * This file holds no DOM code beyond the WebCodecs types, so it is tested
 * under node:test with a fake decoder.
 */

/** One video packet from the scrcpy stream (12-byte header, then the data). */
export interface MirrorPacket {
  /** Codec config (SPS/PPS): no picture of its own, goes before the next keyframe. */
  config: boolean;
  keyframe: boolean;
  /** Presentation time in microseconds (0 for config packets). */
  pts: number;
  data: Uint8Array;
}

/** scrcpy control message type that asks the phone to restart its video encoder (scrcpy 3.x). */
export const RESET_VIDEO = 17;

/** The bytes of a RESET_VIDEO control message (the type byte alone, as scrcpy sends it). */
export function resetVideoMessage(): Uint8Array {
  return Uint8Array.of(RESET_VIDEO);
}

const CONFIG_BIT = 1n << 63n;
const KEY_BIT = 1n << 62n;
const PTS_MASK = KEY_BIT - 1n;

/**
 * Reads whole packets from the scrcpy video stream. Bytes arrive in any
 * chunk sizes; call `push` with each chunk and get back the packets it
 * completed (a packet split over chunks comes out once it is whole).
 */
export class MirrorPacketReader {
  private buf = new Uint8Array(0);

  /**
   * Adds one chunk of the stream.
   * @param chunk the bytes just read from the socket.
   * @returns the packets that are now complete, in order.
   */
  push(chunk: Uint8Array): MirrorPacket[] {
    const joined = new Uint8Array(this.buf.length + chunk.length);
    joined.set(this.buf);
    joined.set(chunk, this.buf.length);
    const out: MirrorPacket[] = [];
    let at = 0;
    while (joined.length - at >= 12) {
      const view = new DataView(joined.buffer, joined.byteOffset + at, 12);
      const flags = view.getBigUint64(0);
      const len = view.getUint32(8);
      if (joined.length - at - 12 < len) break;
      const config = (flags & CONFIG_BIT) !== 0n;
      out.push({
        config,
        keyframe: !config && (flags & KEY_BIT) !== 0n,
        pts: config ? 0 : Number(flags & PTS_MASK),
        data: joined.slice(at + 12, at + 12 + len),
      });
      at += 12 + len;
    }
    this.buf = joined.slice(at);
    return out;
  }
}

/**
 * The WebCodecs codec string (avc1.PPCCLL) from an H.264 config packet in
 * Annex B form: profile, constraints and level are the three bytes after the
 * SPS NAL header.
 * @param config the config packet's data (start codes, SPS, PPS).
 * @returns the codec string, or undefined when the packet holds no SPS.
 */
export function avcCodec(config: Uint8Array): string | undefined {
  for (let i = 0; i + 7 < config.length; i++) {
    const three = config[i] === 0 && config[i + 1] === 0 && config[i + 2] === 1;
    if (!three) continue;
    const nal = config[i + 3]!;
    if ((nal & 0x1f) !== 7) continue;
    const hex = (b: number) => b.toString(16).padStart(2, "0");
    return `avc1.${hex(config[i + 4]!)}${hex(config[i + 5]!)}${hex(config[i + 6]!)}`;
  }
  return undefined;
}

/** What the page knows about where it runs, for choosing the decoder. */
export interface MirrorEnv {
  userAgent: string;
  /** VideoDecoder and EncodedVideoChunk exist. */
  hasWebCodecs: boolean;
  /** VideoDecoder.isConfigSupported said yes for H.264 (undefined: not asked yet). */
  h264Supported?: boolean;
  /** The host offers the Rust FFmpeg decoder (desktop app with the native part). */
  hasRustDecoder: boolean;
}

/** Which decoder the mirror uses: WebCodecs, the host's Rust FFmpeg, or none. */
export type MirrorDecoderKind = "webcodecs" | "rust-ffmpeg" | "none";

/**
 * True for a Linux WebKitGTK webview (WebKit on Linux that is not Chrome or
 * Android), where WebCodecs H.264 is missing or has no GStreamer decoder.
 * @param userAgent navigator.userAgent.
 */
export function isLinuxWebKitGtk(userAgent: string): boolean {
  return /Linux/.test(userAgent) && /AppleWebKit/.test(userAgent) && !/Chrome|Chromium|Android|Edg\//.test(userAgent);
}

/**
 * Picks the decoder: WebCodecs when it exists and plays H.264, otherwise the
 * Rust FFmpeg decoder when the host has it. On Linux WebKitGTK WebCodecs is
 * used only when it said yes to H.264, never on a guess.
 * @param env what the page knows about where it runs.
 * @returns the decoder to use and why, for the status line.
 */
export function pickMirrorDecoder(env: MirrorEnv): { kind: MirrorDecoderKind; why: string } {
  const gtk = isLinuxWebKitGtk(env.userAgent);
  const webcodecs = env.hasWebCodecs && (gtk ? env.h264Supported === true : env.h264Supported !== false);
  if (webcodecs) return { kind: "webcodecs", why: "WebCodecs H.264" };
  const reason = !env.hasWebCodecs ? "no WebCodecs" : gtk ? "WebKitGTK cannot play H.264" : "WebCodecs cannot play H.264";
  if (env.hasRustDecoder) return { kind: "rust-ffmpeg", why: `${reason}: Rust FFmpeg decoder` };
  return { kind: "none", why: reason };
}

/** The part of VideoDecoder the mirror uses (a fake one in tests). */
export interface DecoderLike {
  readonly state: CodecState;
  readonly decodeQueueSize: number;
  configure(config: VideoDecoderConfig): void;
  decode(chunk: { type: "key" | "delta"; timestamp: number; data: Uint8Array }): void;
  close(): void;
}

/** One picture from the Rust FFmpeg decoder: RGBA pixels. */
export interface SoftFrame {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/** The host's Rust FFmpeg decoder: takes Annex B packets, returns a picture when one is ready. */
export interface SoftDecoder {
  decode(data: Uint8Array, keyframe: boolean, pts: number): Promise<SoftFrame | null>;
  reset(): void;
}

/** What the mirror needs from the page. */
export interface MirrorOptions {
  /** The decoder chosen by pickMirrorDecoder. */
  kind: MirrorDecoderKind;
  /** Makes a WebCodecs decoder (new VideoDecoder in the app). */
  makeDecoder?: (output: (frame: VideoFrame) => void, error: (e: unknown) => void) => DecoderLike;
  /** The Rust FFmpeg decoder, also the fallback when WebCodecs keeps failing. */
  soft?: SoftDecoder;
  /** Sends a control message to the phone (RESET_VIDEO). */
  sendControl: (bytes: Uint8Array) => void;
  /** Paints a WebCodecs frame (the mirror closes it after). */
  paintFrame?: (frame: VideoFrame) => void;
  /** Paints a Rust FFmpeg picture. */
  paintSoft?: (frame: SoftFrame) => void;
  /** Tells the page the decoder changed (shown in the status line). */
  onSwitch?: (kind: MirrorDecoderKind, why: string) => void;
  now?: () => number;
}

/** 60 fps: one frame every 16 667 µs, used when the phone sends no pts. */
export const FRAME_US = 16_667;
/** More queued packets than this means the decoder is behind: skip to the next keyframe. */
const MAX_QUEUE = 8;
/** WebCodecs errors within this time that move the mirror to the Rust decoder. */
const ERROR_WINDOW_MS = 10_000;
const MAX_ERRORS = 3;

/**
 * Feeds scrcpy packets to the chosen decoder at 60 fps, recovers with
 * RESET_VIDEO when the decoder breaks or falls behind, and moves to the Rust
 * FFmpeg decoder when WebCodecs keeps failing.
 */
export class MirrorDecoder {
  kind: MirrorDecoderKind;
  private dec: DecoderLike | null = null;
  private codec = "";
  private config: Uint8Array | null = null;
  private needKey = true;
  private lastReset = -Infinity;
  private errors: number[] = [];
  private ts = 0;
  private softBusy: Promise<void> = Promise.resolve();
  /** Pictures painted, and RESET_VIDEO messages sent (for the status line and tests). */
  painted = 0;
  resets = 0;

  private readonly opts: MirrorOptions;

  /** @param opts what the mirror needs from the page. */
  constructor(opts: MirrorOptions) {
    this.opts = opts;
    this.kind = opts.kind;
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  /**
   * Asks the phone to restart its encoder (at most once a second) and waits
   * for the next keyframe.
   */
  requestReset(): void {
    this.needKey = true;
    const t = this.now();
    if (t - this.lastReset < 1000) return;
    this.lastReset = t;
    this.resets++;
    this.opts.sendControl(resetVideoMessage());
  }

  private closeDecoder(): void {
    try {
      this.dec?.close();
    } catch {
      // already closed
    }
    this.dec = null;
  }

  private onError(): void {
    this.closeDecoder();
    const t = this.now();
    this.errors = this.errors.filter((e) => t - e < ERROR_WINDOW_MS);
    this.errors.push(t);
    if (this.errors.length >= MAX_ERRORS && this.opts.soft) {
      this.kind = "rust-ffmpeg";
      this.opts.onSwitch?.("rust-ffmpeg", "WebCodecs kept failing: Rust FFmpeg decoder");
    }
    this.requestReset();
  }

  private openDecoder(codec: string): void {
    this.closeDecoder();
    if (!this.opts.makeDecoder) return;
    this.dec = this.opts.makeDecoder(
      (f) => {
        try {
          this.opts.paintFrame?.(f);
          this.painted++;
        } finally {
          f.close();
        }
      },
      () => this.onError(),
    );
    this.dec.configure({ codec, optimizeForLatency: true, hardwareAcceleration: "prefer-hardware" });
    this.codec = codec;
  }

  /**
   * Takes one packet from the stream.
   * @param p the packet (config, keyframe or delta).
   */
  push(p: MirrorPacket): void {
    if (p.config) {
      this.config = p.data;
      const codec = avcCodec(p.data);
      if (this.kind === "webcodecs" && codec && (codec !== this.codec || !this.dec || this.dec.state === "closed")) this.openDecoder(codec);
      if (this.kind === "rust-ffmpeg") this.opts.soft?.reset();
      this.needKey = true;
      return;
    }
    if (this.needKey && !p.keyframe) return this.requestReset();
    // The config goes in front of the keyframe so the decoder (and FFmpeg) has SPS/PPS with the picture.
    const data = p.keyframe && this.config ? join(this.config, p.data) : p.data;
    this.ts = p.pts > 0 ? p.pts : this.ts + FRAME_US;
    if (this.kind === "rust-ffmpeg") return this.pushSoft(data, p.keyframe);
    if (this.kind !== "webcodecs") return;
    if (!this.dec || this.dec.state !== "configured") {
      if (this.config && avcCodec(this.config)) this.openDecoder(avcCodec(this.config)!);
      if (!this.dec || this.dec.state !== "configured") return this.requestReset();
    }
    if (this.dec.decodeQueueSize > MAX_QUEUE) return this.requestReset();
    this.needKey = false;
    try {
      this.dec.decode({ type: p.keyframe ? "key" : "delta", timestamp: this.ts, data });
    } catch {
      this.onError();
    }
  }

  private pushSoft(data: Uint8Array, keyframe: boolean): void {
    const soft = this.opts.soft;
    if (!soft) return;
    this.needKey = false;
    const ts = this.ts;
    this.softBusy = this.softBusy.then(async () => {
      const f = await soft.decode(data, keyframe, ts).catch(() => null);
      if (f) {
        this.opts.paintSoft?.(f);
        this.painted++;
      }
    });
  }

  /** Waits until the Rust decoder has finished the packets given so far (for tests and closing). */
  idle(): Promise<void> {
    return this.softBusy;
  }

  /** Stops decoding and frees the decoder. */
  close(): void {
    this.closeDecoder();
    this.kind = "none";
  }
}

function join(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}
