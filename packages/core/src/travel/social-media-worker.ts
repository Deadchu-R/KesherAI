import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ffInput } from "../ffmpeg-input.js";

const exec = promisify(execFile);
const MAX_SECONDS = 600;
const MAX_FRAMES = 12;
const YT_ARGS = ["--ignore-config", "--no-plugin-dirs", "--no-playlist", "--no-cache-dir", "--no-progress",
  "--socket-timeout", "15", "--retries", "1", "--fragment-retries", "1"];

type RunMediaProcess = (file: string, args: string[], options: {
  cwd: string; windowsHide: boolean; maxBuffer: number; signal?: AbortSignal; timeout: number;
}) => Promise<{ stdout: string }>;

/** Source information returned by yt-dlp for one short video. */
export interface SocialMediaMetadata {
  id: string;
  title: string;
  description: string | null;
  uploader: string | null;
  duration: number | null;
}

/** One timed subtitle track, normalized from the source's caption file. */
export interface SocialMediaCaption {
  language: string;
  cues: { startMs: number; endMs: number; text: string }[];
}

/** The complete in-memory media result, or a platform request to sign in. */
export type SocialMediaResult =
  | { ok: true; metadata: SocialMediaMetadata; captions: SocialMediaCaption[]; audioWav: Buffer; keyframes: Buffer[] }
  | { ok: false; code: "AUTH_REQUIRED" };

/** Installed executable paths and cancellation for one media job. */
export interface SocialMediaWorkerOptions {
  ytDlp?: string;
  ffmpeg?: string;
  signal?: AbortSignal;
  /** Optional child-process runner, defaulting to Node's execFile. */
  run?: RunMediaProcess;
}

function publicVideoUrl(input: string): string {
  const url = new URL(input);
  const host = url.hostname;
  const path = url.pathname;
  const supported = (
    (/^(?:www\.|m\.)?youtube\.com$/.test(host) && /^\/shorts\/[\w-]{11}\/?$/.test(path)) ||
    (/^(?:www\.)?instagram\.com$/.test(host) && /^\/reels?\/[\w-]+\/?$/.test(path)) ||
    (/^(?:www\.|m\.)?tiktok\.com$/.test(host) && /^\/@[\w.-]+\/video\/\d+\/?$/.test(path)) ||
    (/^(?:vm|vt)\.tiktok\.com$/.test(host) && /^\/[\w-]+\/?$/.test(path)) ||
    (host === "www.tiktok.com" && /^\/t\/[\w-]+\/?$/.test(path))
  );
  if (!supported || url.protocol !== "https:" || url.username || url.password || url.port) {
    throw new Error("Expected a public TikTok video, Instagram Reel, or YouTube Short HTTPS URL.");
  }
  return `${url.origin}${path}`;
}

function needsSignIn(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("stderr" in error) || typeof error.stderr !== "string") return false;
  return /\b(?:login|log[ -]?in|sign[ -]?in|authentication)\s+(?:is\s+)?required\b|\b(?:log|sign) in to (?:confirm|view|watch|access)\b|\b(?:requires? (?:a )?(?:login|authentication)|use --cookies(?:-from-browser)?|private (?:video|account))\b/i.test(error.stderr);
}

function readMetadata(stdout: string): SocialMediaMetadata {
  const value = JSON.parse(stdout) as Partial<SocialMediaMetadata> | null;
  if (!value || typeof value.id !== "string" || typeof value.title !== "string") {
    throw new Error("yt-dlp did not return video metadata.");
  }
  const duration = typeof value.duration === "number" && value.duration > 0 ? value.duration : null;
  if (duration !== null && duration > MAX_SECONDS) throw new Error("The video exceeds ten minutes.");
  return {
    id: value.id,
    title: value.title,
    description: typeof value.description === "string" ? value.description : null,
    uploader: typeof value.uploader === "string" ? value.uploader : null,
    duration,
  };
}

function captionTime(stamp: string): number {
  return stamp.replace(",", ".").split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0) * 1000;
}

async function readCaptions(dir: string, files: string[]): Promise<SocialMediaCaption[]> {
  const tracks: SocialMediaCaption[] = [];
  for (const file of files.sort()) {
    const track = /^source\.([\w-]+)\.(?:vtt|srt)$/.exec(file);
    if (!track) continue;
    const path = join(dir, file);
    if ((await stat(path)).size > 1024 * 1024) continue;
    const text = await readFile(path, "utf8");
    const cues = [];
    for (const block of text.split(/\r?\n[ \t]*\r?\n/)) {
      const cue = /^(?:[^\r\n]*\r?\n)?((?:\d+:)?\d{2}:\d{2}[.,]\d{3})[ \t]+-->[ \t]+((?:\d+:)?\d{2}:\d{2}[.,]\d{3})[^\r\n]*\r?\n([\s\S]+)/.exec(block);
      if (!cue) continue;
      const content = cue[3]!.replace(/<[^>]*>/g, "").trim();
      if (content) cues.push({ startMs: Math.round(captionTime(cue[1]!)), endMs: Math.round(captionTime(cue[2]!)), text: content });
    }
    if (cues.length) tracks.push({ language: track[1]!, cues });
  }
  return tracks;
}

/**
 * Downloads one public social video with yt-dlp and uses FFmpeg child processes to extract mono PCM and sampled JPEGs.
 * @param input - The HTTPS link to a TikTok video, Instagram Reel, or YouTube Short.
 * @param options - Installed binaries (PATH by default) and an optional cancellation signal.
 * @returns Metadata, available timed captions, a 16 kHz WAV and chronological frames, or an authentication signal.
 */
export async function runSocialMediaWorker(input: string, options: SocialMediaWorkerOptions = {}): Promise<SocialMediaResult> {
  const url = publicVideoUrl(input);
  options.signal?.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), "kesher-social-"));
  const processOptions = { cwd: dir, windowsHide: true, maxBuffer: 1024 * 1024, signal: options.signal };
  const ffmpeg = options.ffmpeg ?? "ffmpeg";
  const ytDlp = options.ytDlp ?? "yt-dlp";
  const run = options.run ?? exec;
  try {
    let stdout: string;
    try {
      ({ stdout } = await run(ytDlp, [...YT_ARGS,
        "--match-filters", `!is_live & duration <=? ${MAX_SECONDS}`, "--max-filesize", "100M",
        ...(options.ffmpeg ? ["--ffmpeg-location", ffmpeg] : []), "-f", "bv*[height<=1080]+ba/b[height<=1080]/b",
        "--print", "after_move:%(.{id,title,description,uploader,duration})j", "-o", "source.%(ext)s", "--", url,
      ], { ...processOptions, timeout: 180_000 }));
    } catch (error) {
      options.signal?.throwIfAborted();
      if (needsSignIn(error)) return { ok: false, code: "AUTH_REQUIRED" };
      throw error;
    }

    if (!stdout.trim()) throw new Error("yt-dlp skipped the video or did not finish downloading it.");
    const metadata = readMetadata(stdout);
    const files = await readdir(dir);
    // The selected media formats use container extensions distinct from the subtitle sidecars.
    const source = files.find((file) => /^source\.(?:mp4|webm|mkv|mov|flv|3gp|ts|m4v)$/.test(file));
    if (!source) throw new Error("yt-dlp did not produce a video file.");
    const convert = (args: string[]) => run(ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-nostdin",
      ...ffInput(source, ["-format_whitelist", "mov,matroska,webm,flv,mpegts"]), ...args,
    ], { ...processOptions, timeout: 60_000 });
    await convert(["-vn", "-map", "0:a:0", "-t", String(MAX_SECONDS), "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "audio.wav"]);
    const interval = Math.max(1, (metadata.duration ?? MAX_FRAMES) / MAX_FRAMES);
    await convert(["-an", "-map", "0:v:0", "-t", String(MAX_SECONDS), "-vf",
      `select=isnan(prev_selected_t)+gte(t-prev_selected_t\\,${interval}),scale=640:640:force_original_aspect_ratio=decrease`,
      "-fps_mode", "vfr", "-frames:v", String(MAX_FRAMES), "-q:v", "3", "frame-%02d.jpg"]);
    const frameFiles = (await readdir(dir)).filter((file) => /^frame-\d{2}\.jpg$/.test(file)).sort();
    if (!frameFiles.length) throw new Error("FFmpeg did not produce any video frames.");

    // Caption traffic can be throttled independently of the video. Keep the media when no track can be fetched.
    const fetchCaptions = async (kind: string, languages: string) => {
      await run(ytDlp, [...YT_ARGS, "--skip-download", kind, "--sub-langs", languages, "--sub-format", "vtt/srt",
        "-o", "source.%(ext)s", "--", url,
      ], { ...processOptions, timeout: 30_000 }).catch(() => options.signal?.throwIfAborted());
      return readCaptions(dir, await readdir(dir));
    };
    let captions = await fetchCaptions("--write-subs", "all,-live_chat");
    if (!captions.length) captions = await fetchCaptions("--write-auto-subs", ".*-orig,en,he,iw");
    const [audioWav, keyframes] = await Promise.all([
      readFile(join(dir, "audio.wav")),
      Promise.all(frameFiles.map((file) => readFile(join(dir, file)))),
    ]);
    options.signal?.throwIfAborted();
    return { ok: true, metadata, captions, audioWav, keyframes };
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
