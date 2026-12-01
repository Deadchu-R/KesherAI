/**
 * H.264 for the phone's remote viewer (remote-desktop.ts live route): instead of one JPEG or PNG per picture, the
 * pictures are fed to one long-lived FFmpeg process that encodes them with the graphics card (video-encoder.ts) or
 * x264 as a low-delay stream; the phone decodes it with WebCodecs. Static screens cost very little (only changes are
 * sent), and text stays sharper at the same bitrate.
 *
 * Pure parts: the FFmpeg arguments, splitting the stream into frames (an access-unit delimiter before each), the
 * codec string from the SPS, and the bitrate steps from the round-trip time. {@link LiveVideo} runs the process
 * (a fake in tests). A keyframe on request or a bitrate change restarts the process (its first frame is a keyframe).
 * When no frame comes out in a few seconds the caller falls back to JPEG.
 */
import { spawn } from "node:child_process";
import { liveEncoderArgs, type VideoEncoder } from "./video-encoder.js";

/** The bitrate steps (kbps), lowest first. */
export const BITRATE_STEPS = [800, 1500, 3000, 6000] as const;

/** Round-trip time (ms) below which each step is allowed: step 3 under 70, 2 under 140, 1 under 260, else 0. */
const RTT_FOR = [Infinity, 260, 140, 70];

/** The rate controller's memory. */
export interface RateState {
  /** Index into {@link BITRATE_STEPS}. */
  level: number;
  /** Samples in a row that allowed a higher step. */
  up: number;
}

/**
 * The next bitrate step from a new round-trip sample: down at once when the link got slow, up one step only after three
 * samples in a row that allow it (so it does not flap).
 *
 * @param s - The state.
 * @param rttMs - The newest round-trip time.
 */
export function stepBitrate(s: RateState, rttMs: number): RateState {
  const allowed = RTT_FOR.reduce((best, limit, i) => (rttMs < limit ? i : best), 0);
  if (allowed < s.level) return { level: allowed, up: 0 };
  if (allowed > s.level) return s.up + 1 >= 3 ? { level: s.level + 1, up: 0 } : { level: s.level, up: s.up + 1 };
  return { level: s.level, up: 0 };
}

/**
 * FFmpeg's arguments for the live stream: pictures (PNG or JPEG) in on stdin, raw H.264 with an access-unit delimiter
 * before each frame out on stdout. Little buffering anywhere (the picture is encoded as it arrives).
 *
 * @param enc - The encoder.
 * @param type - The pictures' format.
 * @param kbps - The bitrate.
 */
export function streamArgs(enc: VideoEncoder, type: "image/png" | "image/jpeg", kbps: number): string[] {
  const a = liveEncoderArgs(enc, kbps);
  return [
    "-hide_banner", "-loglevel", "error", ...a.input,
    "-fflags", "nobuffer", "-probesize", "32", "-analyzeduration", "0",
    "-f", "image2pipe", "-c:v", type === "image/png" ? "png" : "mjpeg", "-framerate", "30", "-i", "-",
    "-fps_mode", "passthrough",
    "-vf", `scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p${a.filter}`,
    ...a.codec, "-bsf:v", "h264_metadata=aud=insert", "-f", "h264", "-",
  ];
}

/** One encoded frame. */
export interface AccessUnit {
  data: Buffer;
  /** It holds an IDR picture (a decoder can start here). */
  key: boolean;
  /** The codec string (`avc1.42E01E`) when the frame carries the SPS. */
  codec?: string;
}

/** The NAL units of a stream part: where each starts (at its start code) and its type. */
function nals(buf: Buffer): Array<{ at: number; head: number; type: number }> {
  const out: Array<{ at: number; head: number; type: number }> = [];
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) {
      const at = i > 0 && buf[i - 1] === 0 ? i - 1 : i;
      out.push({ at, head: i + 3, type: buf[i + 3]! & 0x1f });
      i += 2;
    }
  }
  return out;
}

/**
 * The codec string WebCodecs wants, from an SPS NAL unit's bytes (profile, constraint flags, level).
 *
 * @param sps - The NAL unit starting at its header byte.
 */
export function codecFromSps(sps: Buffer): string | undefined {
  if (sps.length < 4 || (sps[0]! & 0x1f) !== 7) return undefined;
  return `avc1.${[sps[1]!, sps[2]!, sps[3]!].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Cuts the encoder's byte stream into frames at each access-unit delimiter (NAL type 9). */
export class AuSplitter {
  private buf: Buffer = Buffer.alloc(0);

  /**
   * @param chunk - The next bytes of the stream.
   * @returns The frames that are complete now (the last one waits for the next delimiter).
   */
  push(chunk: Buffer): AccessUnit[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const all = nals(this.buf);
    const starts = all.filter((n) => n.type === 9).map((n) => n.at);
    if (starts.length < 2) {
      // Bytes before the first delimiter are not a frame.
      if (starts.length === 1 && starts[0]! > 0) this.buf = this.buf.subarray(starts[0]!);
      return [];
    }
    const out: AccessUnit[] = [];
    for (let i = 0; i + 1 < starts.length; i++) {
      const data = this.buf.subarray(starts[i]!, starts[i + 1]!);
      const inside = nals(data);
      const sps = inside.find((n) => n.type === 7);
      const spsEnd = sps ? (inside.find((n) => n.at > sps.at)?.at ?? data.length) : 0;
      const codec = sps ? codecFromSps(data.subarray(sps.head, spsEnd)) : undefined;
      out.push({ data: Buffer.from(data), key: inside.some((n) => n.type === 5), ...(codec ? { codec } : {}) });
    }
    this.buf = this.buf.subarray(starts[starts.length - 1]!);
    return out;
  }

  /**
   * The frame still waiting for the next delimiter, when it holds a picture (the encoder wrote a whole frame and went
   * quiet: without this the newest picture would only show when the next one comes).
   */
  flush(): AccessUnit[] {
    const inside = nals(this.buf);
    if (!inside.some((n) => n.type === 1 || n.type === 5) || inside[0]?.type !== 9) return [];
    const data = this.buf;
    this.buf = Buffer.alloc(0);
    const sps = inside.find((n) => n.type === 7);
    const spsEnd = sps ? (inside.find((n) => n.at > sps.at)?.at ?? data.length) : 0;
    const codec = sps ? codecFromSps(data.subarray(sps.head, spsEnd)) : undefined;
    return [{ data: Buffer.from(data), key: inside.some((n) => n.type === 5), ...(codec ? { codec } : {}) }];
  }
}

/** A running encoder process, as {@link LiveVideo} sees it (tests pass a fake). */
export interface VideoProc {
  /** Writes a picture; false when the pipe is full (the picture is dropped). */
  write(data: Buffer): boolean;
  onData(fn: (chunk: Buffer) => void): void;
  onExit(fn: () => void): void;
  kill(): void;
}

/**
 * Starts FFmpeg with arguments (the real {@link VideoProc}).
 *
 * @param ffmpeg - The program.
 * @param args - From {@link streamArgs}.
 */
export function spawnFfmpeg(ffmpeg: string, args: string[]): VideoProc {
  const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  child.stdin.on("error", () => undefined);
  return {
    write: (d) => child.stdin.write(d),
    onData: (fn) => void child.stdout.on("data", fn),
    onExit: (fn) => {
      child.once("exit", fn);
      child.once("error", fn);
    },
    kill: () => child.kill(),
  };
}

/** What comes out of {@link LiveVideo} with each frame: what was fed with the picture it came from. */
export interface LiveOptions<M> {
  /** Runs the encoder process. */
  start: (type: "image/png" | "image/jpeg", kbps: number) => VideoProc;
  /** A frame is ready, with the `meta` of its picture. */
  onFrame: (au: AccessUnit, meta: M) => void;
  /** The stream does not work here (no frame in {@link LiveVideo.WAIT_MS}, or the process ended at once): use JPEG. */
  onFail: () => void;
}

/** The live encoder of one viewer: feeds pictures to FFmpeg, gets H.264 frames back. */
export class LiveVideo<M> {
  /** How long the first frame may take before the stream is given up on (ms). */
  static readonly WAIT_MS = 4000;
  /** How long the encoder's output may be quiet before the frame in hand counts as complete (ms). */
  static readonly QUIET_MS = 15;
  /** Pictures fed but not yet answered by a frame; more than this are dropped (keeps the delay low). */
  private static readonly MAX_IN_FLIGHT = 4;
  private proc: VideoProc | undefined;
  private key = "";
  private kbps = BITRATE_STEPS[2] as number;
  private queue: Array<{ meta: M; w: number; h: number }> = [];
  private splitter = new AuSplitter();
  private gotAny = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private failed = false;
  private forceKey = false;

  /** @param o - How to run the encoder and what to do with its frames. */
  constructor(private readonly o: LiveOptions<M>) {}

  /** Changes the bitrate (the encoder restarts with the next picture). */
  setBitrate(kbps: number): void {
    if (kbps !== this.kbps) {
      this.kbps = kbps;
      this.drop();
    }
  }

  /** The next frame is a keyframe (a new viewer, a decoder that lost its place): the encoder restarts with the next picture. */
  keyframe(): void {
    this.forceKey = true;
  }

  /**
   * Feeds one picture. A change of format, size or bitrate starts a new process first.
   *
   * @returns False when the picture was dropped (too many in flight, or the stream failed).
   */
  feed(image: Buffer, type: "image/png" | "image/jpeg", w: number, h: number, meta: M): boolean {
    if (this.failed) return false;
    const key = `${type}:${w}x${h}`;
    if (this.forceKey || key !== this.key) {
      this.forceKey = false;
      this.drop();
    }
    if (!this.proc) this.begin(type, key);
    if (this.queue.length >= LiveVideo.MAX_IN_FLIGHT) return false;
    this.queue.push({ meta, w, h });
    return this.proc!.write(image);
  }

  private begin(type: "image/png" | "image/jpeg", key: string): void {
    this.key = key;
    this.gotAny = false;
    this.splitter = new AuSplitter();
    const proc = this.o.start(type, this.kbps);
    this.proc = proc;
    this.timer = setTimeout(() => this.fail(), LiveVideo.WAIT_MS);
    const deliver = (list: AccessUnit[]) => {
      for (const au of list) {
        if (!this.gotAny) {
          this.gotAny = true;
          clearTimeout(this.timer);
        }
        const m = this.queue.shift();
        if (m) this.o.onFrame(au, m.meta);
      }
    };
    let quiet: ReturnType<typeof setTimeout> | undefined;
    proc.onData((chunk) => {
      if (this.proc !== proc) return;
      deliver(this.splitter.push(chunk));
      // A frame is complete when the encoder goes quiet for a moment: do not wait for the next one's delimiter.
      clearTimeout(quiet);
      quiet = setTimeout(() => this.proc === proc && deliver(this.splitter.flush()), LiveVideo.QUIET_MS);
    });
    proc.onExit(() => {
      if (this.proc !== proc) return;
      this.proc = undefined;
      clearTimeout(this.timer);
      if (!this.gotAny) this.fail();
    });
  }

  private fail(): void {
    if (this.failed) return;
    this.failed = true;
    this.drop();
    this.o.onFail();
  }

  private drop(): void {
    clearTimeout(this.timer);
    const p = this.proc;
    this.proc = undefined;
    this.queue = [];
    this.key = "";
    p?.kill();
  }

  /** Ends the process. */
  close(): void {
    this.failed = true;
    this.drop();
  }
}
