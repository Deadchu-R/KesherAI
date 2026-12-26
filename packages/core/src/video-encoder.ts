/**
 * The H.264 encoder for the media prep's proxy and the phone editor's export: the graphics card's encoder (NVENC on
 * NVIDIA, AMF on AMD, Quick Sync on Intel, VideoToolbox on a Mac, VAAPI on Linux) or x264 on the processor. A card's
 * encoder leaves the processor free (a game keeps its frames) and is usually several times faster; x264 works
 * everywhere and is always the fallback.
 *
 * FFmpeg lists encoders it was built with even when the machine has no such card, so each one is tried once with a
 * tiny encode (a fraction of a second) before it is offered, and a real encode that fails falls back to x264.
 * Nothing here starts a process by itself: the caller hands in how to run FFmpeg, so it is tested on its own.
 */

/** Every encoder KesherAI knows, x264 first (the one that always works). */
export const VIDEO_ENCODERS = ["libx264", "h264_nvenc", "h264_amf", "h264_qsv", "h264_videotoolbox", "h264_vaapi"] as const;
/** One of {@link VIDEO_ENCODERS} (FFmpeg's encoder name). */
export type VideoEncoder = (typeof VIDEO_ENCODERS)[number];
/** The setting: "auto" picks the first card encoder that works here, else x264. */
export type EncoderSetting = "auto" | VideoEncoder;
export const ENCODER_SETTINGS: readonly EncoderSetting[] = ["auto", ...VIDEO_ENCODERS];

/** The Linux device VAAPI encodes on (the first render node). */
export const VAAPI_DEVICE = "/dev/dri/renderD128";

/**
 * The card encoders worth trying on a platform, in the order "auto" prefers them (x264 is not in the list).
 *
 * @param platform - `process.platform`.
 */
export function hardwareOrder(platform: string): VideoEncoder[] {
  if (platform === "win32") return ["h264_nvenc", "h264_amf", "h264_qsv"];
  if (platform === "darwin") return ["h264_videotoolbox"];
  if (platform === "linux") return ["h264_nvenc", "h264_vaapi", "h264_qsv"];
  return [];
}

/**
 * The names in `ffmpeg -encoders` output (lines like ` V....D h264_nvenc  NVIDIA NVENC H.264 encoder`).
 *
 * @param text - FFmpeg's list.
 */
export function listedEncoders(text: string): Set<string> {
  return new Set([...text.matchAll(/^\s*V[A-Z.]{5}\s+(\S+)/gm)].map((m) => m[1]!));
}

/** The parts of an FFmpeg command that depend on the encoder. */
export interface EncoderArgs {
  /** Before the first `-i` (VAAPI's device). */
  input: string[];
  /** Added at the end of the picture's filter chain (VAAPI uploads the frames to the card). */
  filter: string;
  /** The codec and its quality options. */
  codec: string[];
}

/**
 * The arguments for one encoder at one quality. `crf` is x264's scale (lower is better and bigger, 18–32 in use);
 * each card encoder gets its own constant-quality option at about the same look.
 *
 * @param enc - The encoder.
 * @param crf - The quality on x264's scale.
 */
export function encoderArgs(enc: VideoEncoder, crf: number): EncoderArgs {
  const q = String(Math.round(crf));
  switch (enc) {
    case "h264_nvenc":
      return { input: [], filter: "", codec: ["-c:v", enc, "-preset", "p4", "-rc", "vbr", "-cq", q, "-b:v", "0"] };
    case "h264_amf":
      return { input: [], filter: "", codec: ["-c:v", enc, "-quality", "balanced", "-rc", "cqp", "-qp_i", q, "-qp_p", q] };
    case "h264_qsv":
      return { input: [], filter: "", codec: ["-c:v", enc, "-preset", "veryfast", "-global_quality", q] };
    case "h264_videotoolbox":
      // VideoToolbox's -q:v runs 1–100 (higher is better): crf 20 → 68, 26 → 58, 30 → 52.
      return { input: [], filter: "", codec: ["-c:v", enc, "-q:v", String(Math.max(1, Math.min(100, Math.round(100 - crf * 1.6))))] };
    case "h264_vaapi":
      return { input: ["-vaapi_device", VAAPI_DEVICE], filter: ",format=nv12,hwupload", codec: ["-c:v", enc, "-qp", q] };
    default:
      return { input: [], filter: "", codec: ["-c:v", "libx264", "-preset", "veryfast", "-crf", q] };
  }
}

/**
 * A tiny test encode (a few black frames to nowhere): it fails when the encoder is built in but the card or its
 * driver is missing.
 *
 * @param enc - The encoder to try.
 */
export function probeArgs(enc: VideoEncoder): string[] {
  const a = encoderArgs(enc, 26);
  return ["-hide_banner", "-loglevel", "error", ...a.input, "-f", "lavfi", "-i", "color=c=black:s=256x144:r=30:d=0.2", "-vf", `format=yuv420p${a.filter}`, "-frames:v", "3", ...a.codec, "-f", "null", "-"];
}

/** How the picker runs FFmpeg: resolves with its stdout (or rejects when it fails). Tests give a fake. */
export type FfmpegExec = (args: string[]) => Promise<string>;

/** What Settings shows: the setting, the encoders that work here, and the one in use. */
export interface EncoderReport {
  setting: EncoderSetting;
  /** The card encoders this FFmpeg was built with, each with whether its test encode worked. */
  tried: Array<{ id: VideoEncoder; ok: boolean }>;
  /** The encoder the next prep or export uses. */
  picked: VideoEncoder;
}

/**
 * Finds once which encoders work on this machine (the list, then a test encode of each card encoder in the
 * platform's order), remembers it, and picks the one to use for a setting. A card encoder that later fails a real
 * encode is marked broken until the next {@link EncoderPicker.reset}.
 */
export class EncoderPicker {
  private found?: Promise<Array<{ id: VideoEncoder; ok: boolean }>>;
  private readonly broken = new Set<VideoEncoder>();

  /**
   * @param exec - Runs FFmpeg.
   * @param platform - `process.platform`.
   * @param remote - Tests the card encoders somewhere else (kesherd); undefined means it cannot, and the test runs here.
   */
  constructor(private readonly exec: FfmpegExec, private readonly platform: string = process.platform, private readonly remote?: () => Promise<Array<{ id: VideoEncoder; ok: boolean }> | undefined>) {}

  /** The card encoders tried, with the result of each (found once, then remembered). */
  tried(): Promise<Array<{ id: VideoEncoder; ok: boolean }>> {
    this.found ??= (async () => {
      const elsewhere = await this.remote?.().catch(() => undefined);
      if (elsewhere) return elsewhere;
      let listed: Set<string>;
      try {
        listed = listedEncoders(await this.exec(["-hide_banner", "-encoders"]));
      } catch {
        return [];
      }
      const out: Array<{ id: VideoEncoder; ok: boolean }> = [];
      // One at a time: two card encoders starting together can both fail on a busy card.
      for (const id of hardwareOrder(this.platform).filter((e) => listed.has(e))) {
        const ok = await this.exec(probeArgs(id)).then(() => true, () => false);
        out.push({ id, ok });
      }
      return out;
    })();
    return this.found;
  }

  /**
   * The encoder to use for a setting: a named card encoder when it works here, the first working one for "auto",
   * else x264.
   *
   * @param setting - The user's setting.
   */
  async pick(setting: EncoderSetting): Promise<VideoEncoder> {
    if (setting === "libx264") return "libx264";
    const works = (await this.tried()).filter((t) => t.ok && !this.broken.has(t.id)).map((t) => t.id);
    if (setting === "auto") return works[0] ?? "libx264";
    return works.includes(setting) ? setting : "libx264";
  }

  /** Marks an encoder broken after a real encode failed with it (the caller then used x264). */
  markBroken(enc: VideoEncoder): void {
    if (enc !== "libx264") this.broken.add(enc);
  }

  /** Forgets what was found (a new driver, a card added): the next pick tries again. */
  reset(): void {
    this.found = undefined;
    this.broken.clear();
  }

  /**
   * What Settings shows.
   *
   * @param setting - The user's setting.
   */
  async report(setting: EncoderSetting): Promise<EncoderReport> {
    return { setting, tried: await this.tried(), picked: await this.pick(setting) };
  }
}

/**
 * Runs an encode with an encoder and, when a card encoder fails, once more with x264 (the card is then marked broken
 * so the next one goes straight to x264).
 *
 * @param picker - The picker (or undefined: the encoder is used as given, with the same fallback).
 * @param enc - The encoder to try first.
 * @param run - Runs the encode with an encoder.
 * @returns The encoder that worked.
 */
export async function encodeWithFallback(picker: EncoderPicker | undefined, enc: VideoEncoder, run: (enc: VideoEncoder) => Promise<void>): Promise<VideoEncoder> {
  try {
    await run(enc);
    return enc;
  } catch (err) {
    if (enc === "libx264") throw err;
    picker?.markBroken(enc);
    await run("libx264");
    return "libx264";
  }
}

/**
 * The codec arguments for a LIVE stream (the phone's remote viewer): low delay, no B-frames, a steady bitrate, one
 * keyframe every `gop` frames. Same encoders and filter needs as {@link encoderArgs}.
 *
 * @param enc - The encoder.
 * @param kbps - The target bitrate in kilobits per second.
 * @param gop - Frames between keyframes.
 */
export function liveEncoderArgs(enc: VideoEncoder, kbps: number, gop = 60): EncoderArgs {
  const b = `${Math.max(200, Math.round(kbps))}k`;
  const rate = ["-b:v", b, "-maxrate", b, "-bufsize", `${Math.max(100, Math.round(kbps / 2))}k`, "-g", String(gop), "-bf", "0"];
  switch (enc) {
    case "h264_nvenc":
      return { input: [], filter: "", codec: ["-c:v", enc, "-preset", "p1", "-tune", "ll", "-rc", "cbr", ...rate] };
    case "h264_amf":
      return { input: [], filter: "", codec: ["-c:v", enc, "-usage", "ultralowlatency", "-rc", "cbr", ...rate] };
    case "h264_qsv":
      return { input: [], filter: "", codec: ["-c:v", enc, "-preset", "veryfast", "-look_ahead", "0", ...rate] };
    case "h264_videotoolbox":
      return { input: [], filter: "", codec: ["-c:v", enc, "-realtime", "1", ...rate] };
    case "h264_vaapi":
      return { input: ["-vaapi_device", VAAPI_DEVICE], filter: ",format=nv12,hwupload", codec: ["-c:v", enc, ...rate] };
    default:
      return { input: [], filter: "", codec: ["-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-profile:v", "baseline", ...rate] };
  }
}
