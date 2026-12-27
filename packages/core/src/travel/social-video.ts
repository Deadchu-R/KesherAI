/**
 * A short social video (TikTok, Instagram Reel, YouTube Short) as text for `trip_from_link`: the post's title and
 * caption, then its subtitles, or (when it has none) what is said in it, through the same speech engine as Study.
 * Read with yt-dlp in a temporary folder that is deleted after; no sign-in and no cookies.
 *
 * Redone from the media worker of task r-20261214-60, without the WAV and the frames nothing read.
 */

import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { DownloadManager } from "@kesher/downloads";
import { ensureFfmpeg } from "../ffmpeg.js";
import { readMedia, type SpeechDeps } from "../speech-tools.js";
import { ensureYtDlp, vttText } from "../youtube-lecture.js";

const exec = promisify(execFile);
/** Longer videos are not short posts: they are refused. */
const MAX_SECONDS = 600;
/** The generic extractor is off: it follows any redirect, also into the home network. */
const YT_ARGS = ["--ignore-config", "--no-playlist", "--no-cache-dir", "--no-progress", "--use-extractors", "default,-generic",
  "--socket-timeout", "15", "--retries", "1"];

/** What was read from one video. */
export interface SocialVideo {
  /** Title, caption and the words of the video, ready for the model. */
  text: string;
  /** False when neither subtitles nor speech could be read: `text` is only what the post says about itself. */
  heard: boolean;
}

/** Reads one short video link (the URL from {@link socialVideoUrl}). */
export type SocialVideoReader = (url: string, signal?: AbortSignal) => Promise<SocialVideo>;

/** The parts {@link readSocialVideo} needs (fakes in tests). */
export interface SocialVideoDeps {
  /** yt-dlp's path. */
  ytDlp: () => Promise<string>;
  /** The words spoken in a downloaded sound or video file. */
  hear: (file: string) => Promise<string>;
  /** The child-process runner. */
  run?: (file: string, args: string[], options: { windowsHide: boolean; maxBuffer: number; timeout: number; signal?: AbortSignal }) => Promise<{ stdout: string }>;
}

/** @returns The link without its tracking query when it is a public TikTok, Reel or Short over https, else undefined. */
export function socialVideoUrl(input: string): string | undefined {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return undefined;
  const h = u.hostname;
  const p = u.pathname;
  const ok =
    (/^((www|m)\.)?youtube\.com$/.test(h) && /^\/shorts\/[\w-]{11}\/?$/.test(p)) ||
    (/^(www\.)?instagram\.com$/.test(h) && /^\/reels?\/[\w-]+\/?$/.test(p)) ||
    (/^((www|m)\.)?tiktok\.com$/.test(h) && /^\/(@[\w.-]+\/video\/\d+|t\/[\w-]+)\/?$/.test(p)) ||
    (/^(vm|vt)\.tiktok\.com$/.test(h) && /^\/[\w-]+\/?$/.test(p));
  return ok ? `${u.origin}${p}` : undefined;
}

/** yt-dlp's error as one the user can act on: these sites often want a sign-in. */
function explain(e: unknown): Error {
  const said = e && typeof e === "object" && "stderr" in e ? String((e as { stderr: unknown }).stderr) : "";
  if (/(log|sign)[ -]?in (is )?(required|to (confirm|view|watch|access))|login required|use --cookies|private (video|account)/i.test(said)) {
    return new Error("This video can only be watched signed in, so it was not read. Ask the user to paste its caption or the places as text.");
  }
  return new Error(`Could not read the video${said ? `: ${said.trim().split("\n").pop()!.slice(0, 200)}` : "."}`);
}

/**
 * Reads a short video: the post's details first, then its subtitles, and only without them the sound (downloaded and
 * transcribed).
 *
 * @param url - A link {@link socialVideoUrl} accepted.
 * @param deps - yt-dlp and the speech reader.
 * @param signal - Cancellation.
 * @returns The text; throws when the video needs a sign-in, is live or too long, or yt-dlp cannot read it.
 */
export async function readSocialVideo(url: string, deps: SocialVideoDeps, signal?: AbortSignal): Promise<SocialVideo> {
  const run = deps.run ?? exec;
  const ytDlp = await deps.ytDlp();
  const dir = await mkdtemp(join(tmpdir(), "kesher-social-"));
  const call = async (args: string[], timeout: number) =>
    (await run(ytDlp, [...YT_ARGS, ...args, "-o", join(dir, "source.%(ext)s"), "--", url], { windowsHide: true, maxBuffer: 1024 * 1024, timeout, ...(signal ? { signal } : {}) })).stdout;
  try {
    const stdout = await call(["--skip-download", "--match-filters", `!is_live & duration <=? ${MAX_SECONDS}`, "--print", "%(.{title,description})j"], 60_000)
      .catch((e: unknown) => {
        signal?.throwIfAborted();
        throw explain(e);
      });
    if (!stdout.trim()) throw new Error("The video is live or longer than ten minutes.");
    const post = JSON.parse(stdout) as { title?: string; description?: string } | null;
    const title = post?.title?.trim() ?? "";
    const caption = post?.description?.trim() ?? "";

    // Subtitles can be throttled on their own: without them the sound is read instead.
    await call(["--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs", "he.*,iw.*,heb.*,en.*,eng.*,.*-orig", "--sub-format", "vtt"], 30_000)
      .catch(() => signal?.throwIfAborted());
    const track = (await readdir(dir)).filter((f) => f.endsWith(".vtt")).sort()[0];
    let words = track ? vttText(await readFile(join(dir, track), "utf8")) : "";
    if (!words) {
      try {
        await call(["-f", "bestaudio/best", "--max-filesize", "100M"], 180_000);
        const media = (await readdir(dir)).find((f) => /^source\.(m4a|mp3|ogg|opus|wav|aac|mp4|webm|mkv|mov)$/.test(f));
        if (media) words = (await deps.hear(join(dir, media))).trim();
      } catch {
        // No speech engine or no sound: the post's own text still names places.
        signal?.throwIfAborted();
      }
    }
    const text = [title, caption === title ? "" : caption, words && `Spoken in the video: ${words}`].filter(Boolean).join("\n");
    return { text, heard: !!words };
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** The app's own reader: KesherAI's yt-dlp and FFmpeg (downloaded on first use, as in Study) and her speech engine. */
export function socialVideoReader(d: { engines: string; downloads: DownloadManager } & Omit<SpeechDeps, "ffmpeg">): SocialVideoReader {
  const dir = { dir: d.engines, downloads: d.downloads };
  const speech: SpeechDeps = { whisper: d.whisper, speech: d.speech, providers: d.providers, ffmpeg: () => ensureFfmpeg(dir) };
  return (url, signal) => readSocialVideo(url, { ytDlp: () => ensureYtDlp(dir), hear: async (file) => (await readMedia(speech, file, 0)).transcript }, signal);
}
