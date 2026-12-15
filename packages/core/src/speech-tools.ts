import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { resolveForTool, type AgentTool } from "@kesher/agent";
import type { ProviderConfig } from "@kesher/providers";
import { detectWav, myLanguages, summarizeParts, transcribeInParts, type DetectEngine } from "./lang-detect.js";
import type { MoonshineEngine } from "./moonshine.js";
import { cloudTranscribe, type WhisperEngine } from "./whisper.js";
import { findScenes } from "./video-cut.js";

/**
 * Speech as tools for chats and agents:
 *
 * - `transcribe_audio`: a recording or video → text (whisper.cpp on this
 *   computer, or Groq / OpenAI when connected and chosen), optionally with times.
 * - `speak_text`: text → an audio file the user can play or download (an
 *   OpenAI voice when connected, otherwise the computer's own voices).
 */

/** Cloud services that transcribe through an OpenAI-compatible endpoint. */
export const CLOUD_STT: Record<string, { model: string; label: string; base: string }> = {
  groq: { model: "whisper-large-v3-turbo", label: "Groq (Whisper large-v3 turbo)", base: "https://api.groq.com/openai/v1" },
  openai: { model: "gpt-4o-mini-transcribe", label: "OpenAI", base: "https://api.openai.com/v1" },
};

const WHISPER_READS = /^\.(wav|mp3|flac|ogg)$/i;
const MEDIA = /^\.(wav|mp3|flac|ogg|m4a|aac|opus|wma|webm|mp4|mkv|mov|avi|3gp|amr)$/i;

function run(cmd: string, args: string[], timeout = 600_000, env?: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024, ...(env ? { env: { ...process.env, ...env } } : {}) }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(new Error((stderr || err.message).toString().trim().split("\n").slice(-3).join(" ")), { code: (err as NodeJS.ErrnoException).code }));
      else resolve(stdout.toString());
    });
  });
}

/** What the speech tools need. */
export interface SpeechDeps {
  whisper: WhisperEngine;
  /** Moonshine v2 streaming INT8 for sub-70 ms English STT on CPU. Undefined when not set up. */
  moonshine?: MoonshineEngine;
  /** The user's choice: `auto`, `local` or `cloud:<id>`; and the spoken language. */
  speech: () => { stt: string; language: string; /** "My languages" (empty: the app's language plus English). */ languages?: string[] };
  providers: () => ProviderConfig[];
  /** FFmpeg's program, downloaded the first time it is needed (videos, and audio types whisper cannot read). */
  ffmpeg?: () => Promise<string>;
}

/** What was detected for a recording: shown as "Detected: Hebrew" with a "transcribe again as …" choice. */
export interface DetectedInfo {
  /** The main language (most parts). */
  lang: string;
  /** Every language heard, in order (more than one when the recording switched). */
  langs: string[];
  /** A language outside "my languages" won with very high confidence. */
  outside: boolean;
  /** Candidates for "transcribe again as …", most likely first. */
  ranked: string[];
  /** The first guess did not fit the text, so another language of mine was used. */
  retried: boolean;
  /** The language was chosen by the user (a forced re-run), not detected. */
  forced?: boolean;
}

/** Extras for {@link transcribeWith}. */
export interface TranscribeOpts {
  /** The language of the app that recorded it (`he` or `en`): the default of "my languages" and the fallback when detection is not available. */
  hint?: string;
}

/**
 * Turns a recording into text with the engine the user chose (like the microphone button does). With the language
 * `auto` on this computer, the language is detected per part of the recording from "my languages" (lang-detect.ts)
 * and the text is checked against its script; without detection (a cloud service, or a file type that is not WAV)
 * the app's language is used when known, else the engine's own guess.
 *
 * @param d - Engines and settings.
 * @param data - The file's bytes.
 * @param ext - Its type, e.g. `.mp3`.
 * @param language - `auto` or a code like `he` (a code is used as it is, no detection).
 * @param timestamps - Keep times (local engine only).
 * @param opts - The app's language as a hint.
 * @returns The text, which engine made it, and what was detected (local engine, `auto` only).
 */
export async function transcribeWith(d: SpeechDeps, data: Buffer, ext: string, language: string, timestamps = false, opts: TranscribeOpts = {}): Promise<{ text: string; engine: string; detected?: DetectedInfo }> {
  const { stt, languages } = d.speech();
  const local = await d.whisper.status();
  const clouds = d.providers().filter((p) => CLOUD_STT[p.id] && p.apiKey);
  const cloudId = stt.startsWith("cloud:") ? stt.slice(6) : stt === "auto" && !(local.engine && local.model) ? clouds[0]?.id : undefined;
  const mine = myLanguages(languages, opts.hint);
  const hinted = language === "auto" && (opts.hint === "he" || opts.hint === "en") ? opts.hint : language;
  if (cloudId) {
    const p = d.providers().find((x) => x.id === cloudId);
    if (!p?.apiKey) throw new Error(`The ${cloudId} connection has no API key.`);
    return { text: await cloudTranscribe(p.baseUrl ?? CLOUD_STT[cloudId]?.base ?? "https://api.openai.com/v1", p.apiKey, CLOUD_STT[cloudId]?.model ?? "whisper-1", data, hinted), engine: cloudId };
  }
  // Route English to Moonshine v2 INT8 for sub-70 ms finalization on CPU; Hebrew/other fall back to Whisper.
  const useMoonshine = d.moonshine?.status().ready && ext.toLowerCase() === ".wav" && (hinted === "en" || (hinted === "auto" && opts.hint !== "he"));
  if (useMoonshine) {
    try {
      const text = await d.moonshine!.transcribe(data);
      if (text.trim()) return { text, engine: "moonshine", detected: { lang: "en", langs: ["en"], outside: false, ranked: mine, retried: false } };
    } catch {
      // Fall through to Whisper on Moonshine failure.
    }
  }
  if (!local.engine || !local.model) throw new Error("Speech to text is not set up yet: turn it on in Settings → Speech (KesherAI downloads whisper.cpp and a model), or connect Groq or OpenAI.");
  if (language === "auto" && ext.toLowerCase() === ".wav") {
    const r = await transcribeInParts(localEngine(d, timestamps), data, mine, timestamps).catch(() => undefined);
    if (r?.parts.length) return { text: r.text, engine: "local", detected: summarizeParts(r.parts) };
  }
  const text = await d.whisper.transcribe(data, hinted, ext, timestamps);
  return { text, engine: "local", ...(language !== "auto" ? { detected: { lang: language, langs: [language], outside: false, ranked: mine, retried: false, forced: true } } : {}) };
}

/** whisper on this computer as the detection engine. */
function localEngine(d: SpeechDeps, timestamps: boolean): DetectEngine {
  return { detect: (w) => d.whisper.detectLanguages(w), transcribe: (w, l) => d.whisper.transcribe(w, l, ".wav", timestamps) };
}

/**
 * The language to transcribe a WAV in when only a code will do (the pieces-with-times path of meetings and video
 * files): a set language as it is; `auto` is detected (one vote over sampled windows); else the app's language.
 *
 * @param d - Engines and settings.
 * @param wav - A WAV.
 * @param language - `auto` or a code.
 * @param hint - The app's language.
 * @returns A language code, or `auto` when nothing is known.
 */
export async function pickLanguage(d: SpeechDeps, wav: Buffer, language: string, hint?: string): Promise<string> {
  if (language !== "auto") return language;
  const vote = await detectWav(localEngine(d, false), wav, myLanguages(d.speech().languages, hint)).catch(() => undefined);
  return vote?.lang ?? (hint === "he" || hint === "en" ? hint : "auto");
}

/**
 * An attached recording or video, read for the model: its transcript, and for a video up to four frames, taken at its
 * shot changes or spread over it (pictures the model can look at). Used when a chat message has such a file attached ("+" → Files).
 *
 * @param d - Engines and settings.
 * @param path - The file (already checked to be inside the chat's folders).
 * @param frames - How many frames to take from a video (0 for none).
 * @returns The transcript (empty when no speech) and the frames as JPEG.
 */
export async function readMedia(d: SpeechDeps, path: string, frames = 4): Promise<{ transcript: string; engine?: string; frames: Buffer[] }> {
  const ext = extname(path).toLowerCase();
  const st = await stat(path);
  if (st.size > 2 * 1024 ** 3) throw new Error("over 2 GB");
  const video = /^\.(mp4|mov|mkv|webm|avi|m4v)$/.test(ext);
  const out: { transcript: string; engine?: string; frames: Buffer[] } = { transcript: "", frames: [] };
  try {
    const usable = WHISPER_READS.test(ext) && st.size < 400 * 1024 ** 2;
    const data = usable ? await readFile(path) : await toWav(path, d.ffmpeg);
    const r = await transcribeWith(d, data, usable ? ext : ".wav", d.speech().language);
    out.transcript = r.text.trim();
    out.engine = r.engine;
  } catch (e) {
    // A video without a sound track, or no speech engine: the frames still help.
    if (!video) throw e;
  }
  if (video && frames > 0 && d.ffmpeg) {
    const ff = await d.ffmpeg();
    // "ffmpeg -i" alone ends with an error but prints the file's length on stderr.
    const probe = await new Promise<string>((ok) => execFile(ff, ["-hide_banner", "-i", path], { timeout: 60_000, windowsHide: true }, (_e, _o, err) => ok(String(err ?? ""))));
    const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(probe));
    const seconds = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
    // At the shot changes when there are some (r-20261203-38: scene score 0.30), else spread evenly. Only for a video
    // up to 30 minutes, and at most a minute of looking, so an attachment never waits long for it.
    const scenes = seconds > 0 && seconds <= 30 * 60 ? await Promise.race([findScenes(ff, path, 0.3).catch(() => []), new Promise<number[]>((ok) => setTimeout(() => ok([]), 60_000).unref())]) : [];
    for (const at of frameTimes(seconds, scenes, frames)) {
      const file = join(tmpdir(), `kesher-frame-${randomUUID()}.jpg`);
      try {
        await run(ff, ["-hide_banner", "-loglevel", "error", "-y", "-ss", at.toFixed(2), "-i", path, "-frames:v", "1", "-vf", "scale='min(768,iw)':-2", "-q:v", "4", file], 120_000);
        out.frames.push(await readFile(file));
      } catch {
        // A frame that could not be taken is skipped.
      } finally {
        await rm(file, { force: true });
      }
    }
  }
  return out;
}

/**
 * When to take a video's frames for the model: one at the start and one just after each shot change, dropping any
 * closer than 8 % of the video to the one before (near the same picture), spread over the list when there are more
 * than `count`, and filled with evenly spread times when there are fewer.
 *
 * @param seconds - The video's length.
 * @param scenes - The shot changes (seconds, in order; video-cut.ts `findScenes`).
 * @param count - How many frames at most.
 * @returns The times, in order.
 */
export function frameTimes(seconds: number, scenes: readonly number[], count: number): number[] {
  if (!(seconds > 0) || count <= 0) return [];
  const gap = seconds * 0.08;
  const even = Array.from({ length: count }, (_, i) => (seconds * (i + 0.5)) / count);
  const kept: number[] = [];
  for (const t of [Math.min(0.5, seconds / 2), ...scenes.map((c) => c + 0.3)]) {
    if (t >= seconds) continue;
    if (!kept.length || t - kept.at(-1)! >= gap) kept.push(t);
  }
  if (kept.length <= 1) return even;
  let picked = kept.length > count ? Array.from({ length: count }, (_, i) => kept[Math.floor((i * kept.length) / count)]!) : kept;
  for (const t of even) {
    if (picked.length >= count) break;
    if (picked.every((p) => Math.abs(p - t) >= gap)) picked = [...picked, t];
  }
  return picked.sort((a, b) => a - b).map((t) => Math.round(t * 100) / 100);
}

/** Converts any audio or video to 16 kHz mono WAV with ffmpeg, when it is installed. */
export async function toWav(path: string, ffmpeg: () => Promise<string> = async () => "ffmpeg"): Promise<Buffer> {
  const out = join(tmpdir(), `kesher-audio-${randomUUID()}.wav`);
  try {
    await run(await ffmpeg(), ["-hide_banner", "-loglevel", "error", "-y", "-i", path, "-vn", "-ac", "1", "-ar", "16000", out], 1_800_000);
    return await readFile(out);
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") throw new Error(`This file type (${extname(path)}) needs FFmpeg to be read. Install it with install_tool (ffmpeg), or give a WAV, MP3, FLAC or OGG file.`);
    throw e;
  } finally {
    await rm(out, { force: true });
  }
}

/**
 * Says text with the computer's own voices into an audio file.
 *
 * @param text - What to say.
 * @param out - The file to write, without extension.
 * @returns The file written.
 */
async function systemVoice(text: string, out: string): Promise<string> {
  const textFile = join(tmpdir(), `kesher-tts-${randomUUID()}.txt`);
  await writeFile(textFile, text, "utf8");
  try {
    if (process.platform === "win32") {
      const file = `${out}.wav`;
      // The text and file come in through the environment, so nothing in them is run as a command.
      const script = "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile($env:KESHER_TTS_OUT); $s.Speak([IO.File]::ReadAllText($env:KESHER_TTS_IN, [Text.Encoding]::UTF8)); $s.Dispose()";
      await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], 600_000, { KESHER_TTS_IN: textFile, KESHER_TTS_OUT: file });
      return file;
    }
    if (process.platform === "darwin") {
      const file = `${out}.aiff`;
      await run("say", ["-f", textFile, "-o", file]);
      return file;
    }
    const file = `${out}.wav`;
    try {
      await run("espeak-ng", ["-f", textFile, "-w", file]);
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") throw new Error("No voice is installed on this computer: install espeak-ng, or connect OpenAI for its voices.");
      throw e;
    }
    return file;
  } finally {
    await rm(textFile, { force: true });
  }
}

/**
 * The speech tools.
 *
 * @param d - Engines and settings.
 * @returns `transcribe_audio` and `speak_text`.
 */
export function speechTools(d: SpeechDeps): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "transcribe_audio",
        description:
          "Turn a recording or video file (WAV, MP3, M4A, OGG, FLAC, MP4, …) into text, on this computer with whisper unless the user chose a cloud service. Use it to summarize meetings, voice notes or videos. Set timestamps: true to get [m:ss] times per line.",
        inputSchema: {
          type: "object",
          properties: {
            path: { type: "string", description: "The audio or video file." },
            language: { type: "string", description: "Language code like he or en; leave out to detect it." },
            timestamps: { type: "boolean" },
          },
          required: ["path"],
        },
      },
      async run(input, ctx) {
        const path = await resolveForTool(ctx.workspace, ctx.extraRoots ?? [], String(input.path ?? ""));
        const ext = extname(path);
        if (!MEDIA.test(ext)) throw new Error(`${basename(path)} is not an audio or video file.`);
        const st = await stat(path);
        if (st.size > 2 * 1024 ** 3) throw new Error("The file is over 2 GB.");
        const usable = WHISPER_READS.test(ext) && st.size < 400 * 1024 ** 2;
        const data = usable ? await readFile(path) : await toWav(path, d.ffmpeg);
        const lang = typeof input.language === "string" && input.language.trim() ? input.language.trim() : d.speech().language;
        const { text, engine } = await transcribeWith(d, data, usable ? ext : ".wav", lang, input.timestamps === true);
        if (!text.trim()) return { output: `${basename(path)}: no speech was found.` };
        return { output: `${basename(path)} (${engine === "local" ? "transcribed on this computer" : `transcribed by ${engine}`}):\n\n${text}` };
      },
    },
    {
      risk: "write",
      spec: {
        name: "speak_text",
        description:
          "Read text aloud into an audio file the user can play and download (for example a summary to listen to, or a voice-over). Uses an OpenAI voice when OpenAI is connected, otherwise the computer's own voices.",
        inputSchema: {
          type: "object",
          properties: {
            text: { type: "string" },
            name: { type: "string", description: "File name without extension, e.g. summary." },
            voice: { type: "string", description: "OpenAI voice: alloy, nova, shimmer, onyx, echo, fable, ash, coral, sage." },
          },
          required: ["text"],
        },
      },
      async run(input, ctx) {
        const text = String(input.text ?? "").trim();
        if (!text) throw new Error("No text to say.");
        if (!ctx.workspace) throw new Error("This conversation has no folder for files.");
        await mkdir(ctx.workspace, { recursive: true });
        const name = (String(input.name ?? "").replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || `speech-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`).slice(0, 60);
        const openai = d.providers().find((p) => p.id === "openai" && p.apiKey);
        if (openai) {
          const res = await fetch(`${(openai.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "")}/audio/speech`, {
            method: "POST",
            headers: { authorization: `Bearer ${openai.apiKey}`, "content-type": "application/json" },
            body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: typeof input.voice === "string" ? input.voice : "nova", input: text.slice(0, 4000), response_format: "mp3" }),
            signal: ctx.signal ?? AbortSignal.timeout(120_000),
          });
          if (!res.ok) throw new Error(`OpenAI answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
          await writeFile(join(ctx.workspace, `${name}.mp3`), Buffer.from(await res.arrayBuffer()));
          return { output: `Saved ${name}.mp3 (OpenAI voice${text.length > 4000 ? "; only the first 4000 characters" : ""}).`, files: [`${name}.mp3`] };
        }
        const file = await systemVoice(text.slice(0, 50_000), join(ctx.workspace, name));
        return { output: `Saved ${basename(file)} (this computer's voice).`, files: [basename(file)] };
      },
    },
  ];
}
