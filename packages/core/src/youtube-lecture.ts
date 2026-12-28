import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { DownloadManager } from "@kesher/downloads";
import { waitForDownload } from "./llamacpp.js";

/**
 * A YouTube lecture as a Study lecture (RESEARCH_LOG "Students, part 20" #1, like YouLearn, NoteGPT and Feynman AI):
 * its captions (the lecturer's own, else YouTube's automatic ones, Hebrew first) through yt-dlp, as text with a [m:ss]
 * mark every half minute, so each part links back to its minute. No captions: the sound, for whisper.
 * yt-dlp (free, open source) is downloaded the first time she uses it, into KesherAI's engines folder.
 */

const run = promisify(execFile);
const FILES: Record<string, string> = { win32: "yt-dlp.exe", linux: "yt-dlp_linux", darwin: "yt-dlp_macos" };
let installing: Promise<string> | undefined;

/** The YouTube video's id from a link (watch, youtu.be, shorts, live, embed), or undefined. */
export function youtubeId(link: string): string | undefined {
  let u: URL;
  try {
    u = new URL(link.trim());
  } catch {
    return undefined;
  }
  if (!/^(www\.|m\.|music\.)?(youtube\.com|youtu\.be)$/.test(u.hostname)) return undefined;
  const id = u.hostname === "youtu.be" ? u.pathname.slice(1) : u.searchParams.get("v") ?? /^\/(shorts|live|embed)\/([\w-]{11})/.exec(u.pathname)?.[2] ?? "";
  return /^[\w-]{11}$/.test(id) ? id : undefined;
}

/**
 * A WebVTT caption file as lecture text: the words in order (YouTube's automatic captions repeat each line as it
 * scrolls; repeats are dropped), with a [m:ss] mark at the start and then about every 30 seconds.
 */
export function vttText(vtt: string): string {
  const out: string[] = [];
  let lastMark = -1;
  let line = "";
  let seen = "";
  for (const block of vtt.replace(/\r/g, "").split(/\n\n+/)) {
    const m = /(\d+):(\d\d):(\d\d)\.\d+\s+-->/.exec(block) ?? /(?:^|\n)()(\d\d):(\d\d)\.\d+\s+-->/.exec(block);
    if (!m) continue;
    const sec = Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    const words = block.split("\n").filter((l) => !/-->/.test(l) && !/^(WEBVTT|Kind:|Language:|NOTE)/.test(l) && !/^\d+$/.test(l.trim())).join(" ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
    if (!words) continue;
    // The scrolling captions: keep only what is new since the last cue.
    const fresh = words.startsWith(seen) ? words.slice(seen.length).trim() : seen.endsWith(words) ? "" : words;
    seen = words;
    if (!fresh) continue;
    if (lastMark < 0 || sec - lastMark >= 30) {
      if (line) out.push(line);
      const mm = Math.floor(sec / 60);
      line = `[${mm >= 60 ? `${Math.floor(mm / 60)}:${String(mm % 60).padStart(2, "0")}` : mm}:${String(sec % 60).padStart(2, "0")}] ${fresh}`;
      lastMark = sec;
    } else line += ` ${fresh}`;
  }
  if (line) out.push(line);
  return out.join("\n");
}

/** yt-dlp on this computer: on the PATH, or downloaded once into the engines folder. */
export async function ensureYtDlp(o: { dir: string; downloads: DownloadManager }): Promise<string> {
  const works = async (cmd: string) => run(cmd, ["--version"], { timeout: 30_000, windowsHide: true }).then(() => true, () => false);
  if (await works("yt-dlp")) return "yt-dlp";
  const file = FILES[process.platform];
  if (!file) throw new Error(`There is no yt-dlp build for ${process.platform}.`);
  const home = join(o.dir, "yt-dlp");
  const exe = join(home, process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
  if (existsSync(exe) && (await works(exe))) return exe;
  installing ??= (async () => {
    await mkdir(home, { recursive: true });
    // Downloaded and checked under a side name: only a program that passed gets the name that is run later.
    const side = join(home, `new-${basename(exe)}`);
    await rm(side, { force: true });
    try {
      const job = o.downloads.enqueue({ url: `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${file}`, dest: side, label: "yt-dlp (reads YouTube lectures)" });
      await waitForDownload(o.downloads, job.id);
      // The program is checked against yt-dlp's own published SHA-256 list before it ever runs.
      const sums = await fetch("https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS").then((r) => (r.ok ? r.text() : ""), () => "");
      const want = sums.split("\n").map((l) => l.trim().split(/\s+/)).find((p) => p[1] === file)?.[0]?.toLowerCase();
      const got = createHash("sha256").update(await readFile(side)).digest("hex");
      if (!want || want !== got) throw new Error("The yt-dlp download did not match its published fingerprint, so it was removed. Try again later.");
      if (process.platform !== "win32") await chmod(side, 0o755);
      if (!(await works(side))) throw new Error("yt-dlp did not start after downloading.");
      await rename(side, exe);
    } catch (e) {
      await rm(side, { force: true });
      throw e;
    }
    return exe;
  })().finally(() => {
    installing = undefined;
  });
  return installing;
}

/**
 * A YouTube video's title and its captions as lecture text; when it has none, its sound file for whisper.
 *
 * @param ytdlp - The yt-dlp program.
 * @param id - The video's id.
 * @param prefer - Caption languages in order (e.g. he, then en).
 */
export async function youtubeLecture(ytdlp: string, id: string, prefer: string[] = ["he", "iw", "en"]): Promise<{ title: string; text?: string; audio?: string; tmp: string }> {
  const tmp = await mkdtemp(join(tmpdir(), "kesher-yt-"));
  // The caller cleans `tmp` after a result; when yt-dlp fails (or times out) part-way, it is deleted here.
  return youtubeLectureIn(tmp, ytdlp, id, prefer).catch(async (e: unknown) => {
    await rm(tmp, { recursive: true, force: true });
    throw e;
  });
}

/** {@link youtubeLecture}'s work, inside its temporary folder. */
async function youtubeLectureIn(tmp: string, ytdlp: string, id: string, prefer: string[]): Promise<{ title: string; text?: string; audio?: string; tmp: string }> {
  const url = `https://www.youtube.com/watch?v=${id}`;
  const langs = [...prefer, ...prefer.map((l) => `${l}-orig`), `${prefer[0]}.*`, "en.*"].join(",");
  const r = await run(ytdlp, ["--no-playlist", "--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs", langs, "--sub-format", "vtt", "--print", "title", "--no-simulate", "-o", join(tmp, "%(id)s.%(ext)s"), url], { timeout: 180_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  const title = r.stdout.split("\n").map((l) => l.trim()).filter(Boolean).pop()?.slice(0, 160) || "YouTube";
  const vtts = (await readdir(tmp)).filter((f) => f.endsWith(".vtt"));
  // The lecturer's own captions in her language first, then automatic ones, then any.
  const rank = (f: string) => {
    const lang = /\.([\w-]+)\.vtt$/.exec(f)?.[1] ?? "";
    const i = prefer.findIndex((p) => lang === p || lang.startsWith(`${p}-`));
    return (i < 0 ? 50 : i * 2) + (/orig|auto/.test(lang) ? 1 : 0);
  };
  const pick = vtts.sort((a, b) => rank(a) - rank(b))[0];
  if (pick) {
    const text = vttText(await readFile(join(tmp, pick), "utf8"));
    if (text.trim()) return { title, text, tmp };
  }
  // No captions: the sound only (m4a / webm audio), for whisper.
  await run(ytdlp, ["--no-playlist", "-f", "bestaudio[ext=m4a]/bestaudio", "-o", join(tmp, "audio.%(ext)s"), url], { timeout: 1_800_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  const audio = (await readdir(tmp)).find((f) => f.startsWith("audio."));
  return { title, ...(audio ? { audio: join(tmp, audio) } : {}), tmp };
}

/** A video found on YouTube for a topic. */
export interface FoundVideo {
  id: string;
  title: string;
  channel?: string;
  /** Seconds. */
  duration?: number;
}

/** yt-dlp's flat search answer (one JSON per line) as videos: ids checked, titles cut, live streams and shorts left out. */
export function parseVideoSearch(out: string): FoundVideo[] {
  const seen = new Set<string>();
  return out.split("\n").flatMap((line): FoundVideo[] => {
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return [];
    }
    if (!j) return [];
    const id = typeof j.id === "string" && /^[\w-]{11}$/.test(j.id) ? j.id : "";
    const duration = Number(j.duration);
    if (!id || seen.has(id) || j.live_status === "is_live" || (Number.isFinite(duration) && duration > 0 && duration < 90)) return [];
    seen.add(id);
    const title = String(j.title ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    const channel = String(j.channel ?? j.uploader ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
    return title ? [{ id, title, ...(channel ? { channel } : {}), ...(Number.isFinite(duration) && duration > 0 ? { duration: Math.round(duration) } : {}) }] : [];
  });
}

/**
 * Lectures on YouTube for a topic (design TopicVideos, students part 29 #7, like Gemini Guided Learning): yt-dlp's
 * search, names only (nothing is downloaded); at most `n`.
 *
 * @param ytdlp - yt-dlp's path.
 * @param query - What to look for (her lecture's title and terms).
 * @param n - How many (at most 10).
 */
export async function youtubeSearch(ytdlp: string, query: string, n = 6): Promise<FoundVideo[]> {
  const q = query.replace(/[\r\n]+/g, " ").replace(/^[-\s]+/, "").trim().slice(0, 150);
  if (q.length < 2) return [];
  const r = await run(ytdlp, ["--flat-playlist", "--dump-json", "--no-warnings", "--ignore-config", `ytsearch${Math.max(1, Math.min(10, n + 2))}:${q}`], { timeout: 60_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  return parseVideoSearch(String(r.stdout)).slice(0, n);
}

/** Removes the temporary folder of a fetch; only a folder this module made under the temporary folder. */
export async function cleanYoutube(tmp: string): Promise<void> {
  const dir = resolve(tmp);
  if (/^kesher-(yt|vid)-/.test(basename(dir)) && dirname(dir) === resolve(tmpdir())) await rm(dir, { recursive: true, force: true });
}

/**
 * A lecture video from a site yt-dlp knows (Panopto, Kaltura, Vimeo, Zoom recordings…) with her sign-in cookies:
 * the video itself (its best quality, as MP4; no size cap, asked 2026-11-17) kept for watching, and its captions when the site has them.
 *
 * @param ytdlp - The yt-dlp program.
 * @param url - The video's page.
 * @param cookies - A Netscape cookies file with her sign-in for that site (or undefined).
 */
export async function webLectureVideo(ytdlp: string, url: string, cookies?: string): Promise<{ title: string; text?: string; video?: string; tmp: string }> {
  // A link that starts like an option is not an address.
  if (url.startsWith("-")) throw new Error("Not an address.");
  const tmp = await mkdtemp(join(tmpdir(), "kesher-vid-"));
  // A download cut off after an hour can leave GBs of video parts: deleted here when it fails (the caller cleans after a result).
  return webLectureVideoIn(tmp, ytdlp, url, cookies).catch(async (e: unknown) => {
    await rm(tmp, { recursive: true, force: true });
    throw e;
  });
}

/** {@link webLectureVideo}'s work, inside its temporary folder. */
async function webLectureVideoIn(tmp: string, ytdlp: string, url: string, cookies?: string): Promise<{ title: string; text?: string; video?: string; tmp: string }> {
  const r = await run(ytdlp, ["--no-playlist", ...(cookies ? ["--cookies", cookies] : []), "-f", "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b", "--merge-output-format", "mp4", "--write-subs", "--write-auto-subs", "--sub-langs", "he,iw,en.*", "--sub-format", "vtt", "--print", "after_move:title", "-o", join(tmp, "video.%(ext)s"), url], { timeout: 3_600_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  const title = r.stdout.split("\n").map((l) => l.trim()).filter(Boolean).pop()?.slice(0, 160) || "Video";
  const files = await readdir(tmp);
  const video = files.find((f) => /^video\.(mp4|webm|mkv|mov)$/.test(f));
  const vtt = files.filter((f) => f.endsWith(".vtt")).sort((a, b) => Number(/\.(he|iw)/.test(b)) - Number(/\.(he|iw)/.test(a)))[0];
  const text = vtt ? vttText(await readFile(join(tmp, vtt), "utf8")) : undefined;
  return { title, ...(text?.trim() ? { text } : {}), ...(video ? { video: join(tmp, video) } : {}), tmp };
}
