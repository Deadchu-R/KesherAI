/**
 * Chapters from marker names (Premiere's "Export markers as chapters", YouTube's chapter list): each named marker on the
 * timeline starts a chapter that lasts until the next one, written into the MP4 itself so players (VLC, QuickTime, phones)
 * show a chapter list and skip between them. Done as a stream copy (no re-encode), so it is fast on any length.
 */
import { execFile } from "node:child_process";
import { rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { cleanMarkers, type Marker } from "./video-timeline.js";

/** The first chapter's name when the first marker is not at the very start (players list chapters from 0:00). */
export const START_NAME = "Start";

/** A chapter: start and end in milliseconds of the video, and its name. */
export interface Chapter {
  start: number;
  end: number;
  title: string;
}

/**
 * The chapters of a video of `total` seconds from its markers: one per marker (a marker with no name is "Chapter N"),
 * each ending where the next begins, the last at the end of the video; a first chapter "Start" is added when the first
 * marker is later than a second. Markers at or after the end are left out; none left gives no chapters.
 *
 * @param markers - Markers (cleaned here: sorted, near twins merged, names cut).
 * @param total - The video's length in seconds.
 * @returns The chapters in order (empty when there are no usable markers).
 */
export function chaptersOf(markers: unknown, total: number): Chapter[] {
  const end = Math.round(total * 1000);
  const list = cleanMarkers(markers).filter((m) => Math.round(m.t * 1000) < end - 100);
  if (!list.length || !(end > 0)) return [];
  const starts: Marker[] = list[0]!.t > 1 ? [{ t: 0, label: START_NAME }, ...list] : [{ ...list[0]!, t: 0 }, ...list.slice(1)];
  return starts.map((m, i) => ({
    start: Math.round(m.t * 1000),
    end: i + 1 < starts.length ? Math.round(starts[i + 1]!.t * 1000) : end,
    title: m.label || `Chapter ${i + 1}`,
  }));
}

/** A value in an FFmpeg metadata file: `=`, `;`, `#`, `\` and line breaks get a backslash. */
const esc = (s: string): string => s.replace(/[=;#\\]/g, (c) => `\\${c}`).replace(/\r?\n/g, "\\\n");

/**
 * The FFmpeg metadata file's text for some chapters (`;FFMETADATA1`, one `[CHAPTER]` each, a millisecond time base).
 *
 * @param chapters - From {@link chaptersOf}.
 */
export function chapterMeta(chapters: readonly Chapter[]): string {
  return `;FFMETADATA1\n${chapters.map((c) => `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${c.start}\nEND=${c.end}\ntitle=${esc(c.title)}\n`).join("")}`;
}

/** The FFmpeg arguments that copy `input` with the chapters of the metadata file `meta` into `output`. */
export function chapterArgs(input: string, meta: string, output: string): string[] {
  return ["-y", "-hide_banner", "-loglevel", "error", "-i", input, "-i", meta, "-map", "0", "-map_metadata", "0", "-map_chapters", "1", "-c", "copy", "-movflags", "+faststart", output];
}

/**
 * Copies a video into a new file with chapters made from the markers (a stream copy, nothing is re-encoded).
 *
 * @param ffmpeg - The FFmpeg program.
 * @param input - The video to copy.
 * @param output - The new file (an .mp4).
 * @param markers - The timeline's markers.
 * @param total - The video's length in seconds.
 * @returns How many chapters were written (0 when there were no usable markers; nothing is written then).
 */
export async function writeChapters(ffmpeg: string, input: string, output: string, markers: unknown, total: number): Promise<number> {
  const chapters = chaptersOf(markers, total);
  if (!chapters.length) return 0;
  const dir = dirname(output), meta = join(dir, `.kesher-chap-${process.pid}-${Date.now()}.txt`);
  try {
    await writeFile(meta, chapterMeta(chapters), "utf8");
    await new Promise<void>((resolve, reject) => {
      execFile(ffmpeg, chapterArgs(input, meta, output), { cwd: dir, timeout: 10 * 60_000, windowsHide: true }, (err, _o, stderr) => (err ? reject(new Error(String(stderr || err.message).slice(-300))) : resolve()));
    });
    return chapters.length;
  } finally {
    await rm(meta, { force: true }).catch(() => undefined);
  }
}

/**
 * Writes the chapters into an MP4 in place (a stream copy into a temporary file beside it, then swapped in; the original
 * stays if FFmpeg fails).
 *
 * @param ffmpeg - The FFmpeg program.
 * @param file - The .mp4 to change.
 * @param markers - The timeline's markers.
 * @param total - The video's length in seconds.
 * @returns How many chapters were written (0 when there were no usable markers; nothing is touched then).
 */
export async function addChapters(ffmpeg: string, file: string, markers: unknown, total: number): Promise<number> {
  const tmp = join(dirname(file), `.kesher-chap-${process.pid}-${Date.now()}-${basename(file)}`);
  try {
    const n = await writeChapters(ffmpeg, file, tmp, markers, total);
    if (n) await rename(tmp, file);
    return n;
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined);
  }
}
