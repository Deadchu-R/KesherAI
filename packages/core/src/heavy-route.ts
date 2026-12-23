import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentTool, ToolContext, ToolOutput } from "@kesher/agent";
import type { GeneratedFile, Provider, ProviderImageRequest } from "@kesher/providers";
import { cleanRunChoice, type ChoiceRefusal, type JobProgress, type RunChoice } from "@kesher/shared";
import { IMAGE_JOB_HEADER } from "./image-progress.js";
import { HEAVY_DEFAULT_VRAM_MB, type JobKind, type JobNeed, type JobTarget } from "./device-profile.js";

/**
 * The laptop guard for the picture, video and music runners (CH-15, after device-profile.ts): before a heavy chat tool
 * runs on this computer it asks `Devices.target`. Here: it runs as before. Another of the user's computers: the job is
 * sent there whole (`POST /api/devices/heavy-run` on that computer, polled until done) and the pictures, videos or
 * sounds it made are copied back into this computer's assets, so the chat shows them as if made here. Nowhere: on
 * battery the tool says so in plain words and runs nothing (heavy work never runs on a laptop on battery); short of
 * graphics memory with no stronger computer online it runs here as before ({@link mayRunHere}), slowly.
 *
 * The input goes across as plain values (a prompt, sizes, a length). Tools that start from a picture in this chat's
 * folder (`animate_picture`, `make_3d`) also send that one picture (at most {@link MAX_SEND_BYTES}); the files they
 * make there come back into the same chat folder. While the other computer works, its progress (phase, step, preview)
 * shows in the chat bubble here, on the PC and on the phone alike.
 */

/** A heavy chat tool: the kind of job, whether it may be sent to another computer, and its starting file's input key. */
export interface HeavyToolSpec {
  kind: JobKind;
  forward: boolean;
  /** The input key that names a picture in the chat's folder, sent along with the job. */
  file?: string;
  /**
   * Assets the result names only in its text (`normal=<id>`), not in `assetIds`: they come back too, and the text is
   * rewritten with this computer's ids (the PBR set's maps, which the chat reads from the text).
   */
  textAssets?: RegExp;
}

/** The heavy chat tools. */
export const HEAVY_TOOLS: Readonly<Record<string, HeavyToolSpec>> = {
  generate_image: { kind: "image", forward: true },
  generate_video: { kind: "video", forward: true },
  animate_picture: { kind: "video", forward: true, file: "image" },
  make_music: { kind: "music", forward: true },
  make_sound: { kind: "music", forward: true },
  make_3d: { kind: "3d", forward: true, file: "image" },
  make_pbr_texture: { kind: "image", forward: true, textAssets: /\b(?:albedo|normal|roughness|ao|height)=([\w-]{1,100})/g },
};

/** The largest starting picture sent to another computer (bytes), and its base64 length. */
export const MAX_SEND_BYTES = 25 * 1024 * 1024;
export const MAX_SEND_B64 = Math.ceil(MAX_SEND_BYTES / 3) * 4;

/** A starting file as it travels to another computer: a plain name and its bytes in base64. */
export interface SentFile {
  name: string;
  data: string;
}

/** Another computer of the user's, with the address and key this computer reaches it with. Never sent to a page. */
export interface PeerAddress {
  name: string;
  url: string;
  token: string;
}

/** What the guard needs from "My devices". */
export interface HeavyRouteDeps {
  /** Where a job runs now (`Devices.target`), with the chat's own choice (`Conversation.runOn`) when it has one. */
  target(job: JobNeed, runOn?: RunChoice): Promise<JobTarget>;
  /** Another computer's address and key, by id (`Devices.peer`). */
  peer(id: string): PeerAddress | undefined;
  /** Saves a file the other computer made as an asset here; returns its new id. */
  saveAsset(data: Uint8Array, mimeType: string, from: string): Promise<string>;
  /** For tests; default the global fetch. */
  fetch?: typeof fetch;
  /** How long to wait between two looks at the other computer's job (ms, default 2000). */
  pollMs?: number;
}

/** Most files one job may bring back, and the largest one (a few seconds of video are well under it). */
const MAX_FILES = 16;
const MAX_FILE_BYTES = 512 * 1024 * 1024;
/** Most assets a result may name in its text (four PBR sets of five maps). */
const MAX_TEXT_ASSETS = 20;
/** An asset id as KesherAI makes them; anything else from another computer is not put into a URL. */
const ASSET_ID = /^[\w-]{1,100}$/;

const KIND_WORDS: Record<JobKind, { he: string; en: string }> = {
  image: { he: "יצירת תמונות", en: "making pictures" },
  video: { he: "יצירת סרטונים", en: "making videos" },
  music: { he: "יצירת מוזיקה וצלילים", en: "making music and sounds" },
  "3d": { he: "יצירת מודלים בתלת־ממד", en: "making 3D models" },
  chat: { he: "מודל צ'אט גדול", en: "a big chat model" },
  code: { he: "מודל קוד גדול", en: "a big code model" },
};

/**
 * Why heavy work does not run on this computer, in plain words.
 *
 * @param t - The router's answer (its `reason` is `battery`, `game`, `pinned` or `low-vram`).
 * @param lang - `he` or `en`.
 */
export function whyNotHere(t: Pick<JobTarget, "reason">, lang: "he" | "en"): string {
  const gb = Math.round(HEAVY_DEFAULT_VRAM_MB / 1024);
  if (t.reason === "battery") return lang === "he" ? "המחשב הזה על סוללה, ועבודה כבדה לא רצה על מחשב נייד על סוללה" : "this computer is on battery, and heavy work never runs on a laptop on battery";
  if (t.reason === "game") return lang === "he" ? "משחק רץ עכשיו במחשב הזה, ועבודה כבדה לא רצה בזמן משחק" : "a game is running on this computer, and heavy work never runs during a game";
  if (t.reason === "pinned") return lang === "he" ? "הצ'אט הזה מוגדר להריץ עבודה כבדה במחשב אחר" : "this chat is set to run heavy work on another computer";
  return lang === "he" ? `למחשב הזה אין מספיק זיכרון גרפי (צריך לפחות ${gb} GB)` : `this computer does not have enough graphics memory (it needs at least ${gb} GB)`;
}

/** Why a chat's chosen computer was refused, in plain words. */
const REFUSED_WORDS: Record<ChoiceRefusal, { he: string; en: string }> = {
  "unknown-computer": { he: "הוא עוד לא דיווח על החומרה שלו או שהוא לא ברשימה", en: "it has not reported its hardware yet, or it is not in My devices" },
  offline: { he: "הוא לא מחובר עכשיו", en: "it is offline now" },
  light: { he: "הוא מחשב נייד על סוללה", en: "it is a laptop on battery" },
  "game-running": { he: "משחק רץ בו עכשיו", en: "a game is running on it now" },
  "too-small": { he: "אין בו מספיק זיכרון לעבודה הזו", en: "it does not have enough memory for this job" },
};

/**
 * The visible line when a chat's chosen computer could not take a heavy job (never a silent fallback): which computer,
 * why, and what happened instead. Empty when there was no refusal.
 *
 * @param t - The router's answer.
 * @param lang - `he` or `en`.
 */
export function choiceNote(t: Pick<JobTarget, "target" | "refused" | "asked" | "name"> & Partial<Pick<JobTarget, "reason">>, lang: "he" | "en"): string {
  if (!t.refused) return "";
  const who = t.asked ?? (lang === "he" ? "המחשב הזה" : "this computer");
  const why = REFUSED_WORDS[t.refused][lang];
  const then = mayRunHere(t) ? (lang === "he" ? "העבודה רצה במחשב הזה לפי החומרה" : "it runs on this computer by hardware")
    : t.target === "peer" ? (lang === "he" ? `העבודה עברה ל-${t.name ?? "מחשב אחר"} לפי החומרה` : `it went to ${t.name ?? "another computer"} by hardware`)
      : lang === "he" ? "אין עכשיו מחשב אחר שיכול לקחת אותה" : "no other computer can take it now";
  return lang === "he" ? `הבחירה של הצ'אט (${who}) לא התקבלה: ${why}. ${then}.` : `This chat's choice (${who}) was not used: ${why}. ${then}.`;
}

/**
 * The message when a heavy job runs nowhere now, or cannot be sent to the computer that could run it.
 *
 * @param t - The router's answer (`none`, or `peer` for a job whose starting file is too large to send).
 * @param kind - The job's kind.
 * @param lang - `he` or `en`.
 */
export function heavyRefusal(t: Pick<JobTarget, "target" | "reason" | "name">, kind: JobKind, lang: "he" | "en"): string {
  const what = KIND_WORDS[kind][lang];
  const why = whyNotHere(t, lang);
  if (t.target === "peer" && t.name) {
    return lang === "he"
      ? `לא הופעל: ${what} — ${why}. ${t.name} יכול להריץ את זה, אבל את הקובץ שהעבודה מתחילה ממנו אי אפשר לשלוח (גדול מ-${MAX_SEND_BYTES / 1048576} MB): פתחו את KesherAI ב-${t.name} ובקשו שם.`
      : `Not run: ${what}: ${why}. ${t.name} can run it, but the file this job starts from cannot be sent (over ${MAX_SEND_BYTES / 1048576} MB): open KesherAI on ${t.name} and ask there.`;
  }
  const fix = t.reason === "game"
    ? lang === "he" ? "סיימו את המשחק או הדליקו את המחשב החזק שלכם (בהמכשירים שלי), ונסו שוב." : "Close the game, or turn on your strong computer (in My devices), and try again."
    : t.reason === "battery"
    ? lang === "he" ? "חברו את המטען, או הדליקו את המחשב החזק שלכם (בהמכשירים שלי), ונסו שוב." : "Plug in the charger, or turn on your strong computer (in My devices), and try again."
    : lang === "he" ? "הדליקו מחשב חזק יותר (בהמכשירים שלי) או בחרו מודל בענן, ונסו שוב." : "Turn on a stronger computer (in My devices) or pick a cloud model, and try again.";
  return lang === "he"
    ? `לא הופעל: ${what} — ${why}, ואין עכשיו מחשב אחר מחובר שיכול לקחת את זה. ${fix}`
    : `Not run: ${what}: ${why}, and no other computer of yours that can take it is online now. ${fix}`;
}

/** A job's answer from the other computer. */
interface RemoteJob {
  state: "running" | "done" | "error";
  result?: ToolOutput;
  error?: string;
  /** The tool's last progress line there. */
  progress?: string;
  /** Its step, phase and preview there. */
  job?: JobProgress;
  /** Goes up with every progress report, so the sender passes on only what is new. */
  tick?: number;
}

/** What a job sent to another computer carries and reports besides its input. */
export interface PeerRunOptions {
  /** The starting picture ({@link readSendFile}). */
  file?: SentFile;
  /** This chat's folder: the files the job made there come back into it. */
  workspace?: string;
  /** A line of progress, already named after the other computer ("Desk-PC: …"). */
  onProgress?(text: string): void;
  /** The job's step, phase and preview, for the chat bubble. */
  onJob?(p: JobProgress): void;
}

/** The header that marks a request one computer sent on for another: it is never sent on again. */
export const FORWARDED_HEADER = "x-kesher-forwarded";

/**
 * Runs one heavy tool on another computer: starts the job there (with its starting picture, if it has one), looks at it
 * until it ends (a video takes minutes, longer than one request may stay open) passing on its progress, and copies what
 * it made into this computer's assets and chat folder. Stop cancels it there too.
 *
 * @param d - The guard's dependencies.
 * @param peer - The computer to run it on.
 * @param tool - The tool's name (one of {@link HEAVY_TOOLS} that may be sent).
 * @param input - The tool's input (only plain values are sent; a download is never started from here).
 * @param signal - The user's Stop.
 * @param opts - The starting file, the chat folder and the progress callbacks.
 * @returns The tool's result with this computer's asset ids and file paths.
 */
export async function runOnPeer(d: HeavyRouteDeps, peer: PeerAddress, tool: string, input: Record<string, unknown>, signal: AbortSignal, opts: PeerRunOptions = {}): Promise<ToolOutput> {
  const f = d.fetch ?? fetch;
  const base = peer.url.replace(/\/+$/, "");
  const headers = { authorization: `Bearer ${peer.token}`, "content-type": "application/json" };
  const call = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const res = await f(`${base}${path}`, { ...init, headers, signal });
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new Error(body.error ?? `${peer.name} answered ${res.status}`);
    return body;
  };
  const body = { tool, input: forwardInput(input), ...(opts.file ? { file: opts.file } : {}) };
  const { id } = await call<{ id: string }>("/api/devices/heavy-run", { method: "POST", body: JSON.stringify(body) });
  if (!ASSET_ID.test(String(id))) throw new Error(`${peer.name} gave no job id`);
  const stop = () => void f(`${base}/api/devices/heavy-run/${id}`, { method: "DELETE", headers }).catch(() => undefined);
  signal.addEventListener("abort", stop, { once: true });
  try {
    let job: RemoteJob;
    let seen = 0;
    for (;;) {
      job = await call<RemoteJob>(`/api/devices/heavy-run/${id}`);
      if (typeof job.tick === "number" && job.tick > seen) {
        seen = job.tick;
        if (typeof job.progress === "string" && job.progress) opts.onProgress?.(`${peer.name}: ${job.progress.slice(0, 300)}`);
        const p = cleanJob(job.job);
        if (p) opts.onJob?.(p);
      }
      if (job.state !== "running") break;
      await delay(d.pollMs ?? 2000, undefined, { signal });
    }
    if (job.state === "error" || !job.result) throw new Error(job.error ?? `${peer.name} finished without a result`);
    return await bringBack(d, f, base, headers.authorization, peer.name, id, job.result, opts.workspace, signal, HEAVY_TOOLS[tool]?.textAssets);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/**
 * Runs a request of the Images page on another computer and saves the returned pictures here.
 *
 * @param d - Saving assets here, and fetch (tests).
 * @param peer - The computer to run it on.
 * @param body - The request as this computer got it.
 * @param signal - Aborted when the page closes the request.
 * @param onJob - Its step, phase and preview there while it works (looked at every `pollMs`, default 1.5 s).
 * @param lang - The language used for the other computer's guard response.
 * @returns The new pictures' asset ids on this computer.
 */
export async function runImagesOnPeer(d: Pick<HeavyRouteDeps, "saveAsset" | "fetch" | "pollMs">, peer: PeerAddress, body: Record<string, unknown>, signal: AbortSignal, onJob?: (p: JobProgress) => void, lang: "he" | "en" = "en"): Promise<string[]> {
  return receiveImagesOnPeer(d, peer, body, signal, (file) => d.saveAsset(file.data, file.mimeType, peer.name), onJob, lang);
}

/** Runs an image request on the peer and hands each returned file to its caller's normal output path. */
async function receiveImagesOnPeer<T>(d: Pick<HeavyRouteDeps, "fetch" | "pollMs">, peer: PeerAddress, body: Record<string, unknown>, signal: AbortSignal, receive: (file: GeneratedFile) => T | Promise<T>, onJob: ((p: JobProgress) => void) | undefined, lang: "he" | "en"): Promise<T[]> {
  for (const k of ["initImage", "mask"]) {
    const v = body[k];
    if (typeof v === "string" && v.length > MAX_SEND_B64 + 100) {
      const mb = MAX_SEND_BYTES / 1048576;
      throw new Error(lang === "he" ? `תמונת המקור גדולה מדי לשליחה אל ${peer.name} (מעל ${mb} MB).` : `The starting picture is too large to send to ${peer.name} (over ${mb} MB).`);
    }
  }
  const f = d.fetch ?? fetch;
  const base = peer.url.replace(/\/+$/, "");
  const authorization = `Bearer ${peer.token}`;
  // The other computer keeps this request's progress under a key of our own; it is looked at until the answer comes.
  const key = randomUUID();
  const polling = new AbortController();
  const pollSignal = AbortSignal.any([signal, polling.signal]);
  const look = async () => {
    while (!pollSignal.aborted) {
      await delay(d.pollMs ?? 1500, undefined, { signal: pollSignal });
      const r = await f(`${base}/api/images/progress/${key}`, { headers: { authorization }, signal: pollSignal }).catch(() => undefined);
      const p = r?.ok ? cleanJob(await r.json().catch(() => undefined)) : undefined;
      if (p && !pollSignal.aborted) onJob?.(p);
    }
  };
  if (onJob) void look().catch(() => undefined);
  let res: Response;
  try {
    res = await f(`${base}/api/images`, { method: "POST", headers: { authorization, "accept-language": lang, "content-type": "application/json", [FORWARDED_HEADER]: "1", [IMAGE_JOB_HEADER]: key }, body: JSON.stringify(body), signal });
  } catch (err) {
    if (signal.aborted) throw err;
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(lang === "he"
      ? `השליחה אל ${peer.name} נכשלה (${detail}). בדקו שהמחשב מחובר ונסו שוב.`
      : `Sending to ${peer.name} failed (${detail}). Check that the computer is online and try again.`, { cause: err });
  } finally {
    polling.abort();
  }
  const out = (await res.json().catch(() => ({}))) as { assets?: Array<{ id?: unknown }>; error?: string };
  if (!res.ok) throw new Error(out.error ?? `${peer.name} answered ${res.status}`);
  const files: T[] = [];
  for (const asset of Array.isArray(out.assets) ? out.assets.slice(0, MAX_FILES) : []) {
    const id = String(asset?.id ?? "");
    if (!ASSET_ID.test(id)) continue;
    const { data, mime } = await fetchCapped(f, `${base}/api/assets/${id}`, authorization, peer.name, signal);
    files.push(await receive({ data, mimeType: mime }));
  }
  return files;
}

/**
 * Runs a direct provider image job through the laptop guard, leaving file storage to its caller.
 *
 * @param d - The device router, when available.
 * @param provider - The selected image provider.
 * @param modelId - The public model id understood by the peer's Images endpoint.
 * @param request - The generation request, with any starting image and mask.
 * @param signal - Stops the request.
 * @param userText - The user's words, for the language of a refusal.
 */
export async function generateGuardedImage(d: Pick<HeavyRouteDeps, "target" | "peer" | "fetch" | "pollMs"> | undefined, provider: Provider, modelId: string, request: ProviderImageRequest, signal?: AbortSignal, userText = request.prompt): Promise<GeneratedFile[]> {
  if (d && provider.location === "local") {
    const t = await d.target({ kind: "image" });
    if (!mayRunHere(t)) {
      const lang = /[\u05d0-\u05ea]/.test(userText) ? "he" : "en";
      const peer = t.target === "peer" && t.id ? d.peer(t.id) : undefined;
      if (!peer) throw new Error(heavyRefusal({ ...t, target: "none" }, "image", lang));
      const { providerModelId: _providerModelId, initImage, mask, steps, onProgress, ...rest } = request;
      const body = {
        ...rest, modelId, ...(steps ? { steps } : {}),
        ...(initImage ? { initImage: Buffer.from(initImage).toString("base64") } : {}),
        ...(mask ? { mask: Buffer.from(mask).toString("base64") } : {}),
      };
      return receiveImagesOnPeer<GeneratedFile>(d, peer, body, signal ?? new AbortController().signal, (file) => file, onProgress, lang);
    }
  }
  return provider.generateImage!(request, signal);
}

/** The input as it may go to another computer: plain values only, long text cut, and never a download "yes". */
export function forwardInput(input: Record<string, unknown>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(input).slice(0, 32)) {
    if (k === "download" || !/^\w{1,40}$/.test(k)) continue;
    if (typeof v === "string") out[k] = v.slice(0, 10_000);
    else if ((typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean") out[k] = v;
  }
  return out;
}

/** The path a picture is named by in the chat (`[Attached: x.png]` or `x.png`), as the media tools read it. */
const attachedPath = (ref: unknown) => String(ref ?? "").replace(/^\[?Attached:\s*/i, "").replace(/\]$/, "").trim();

/** Whether `file` lies inside `root`. */
const inside = (root: string, file: string) => {
  const rel = relative(root, file);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

/** A file name safe on any computer (letters, digits, dot, dash, underscore), at most 100 characters. */
const safeName = (name: string) => basename(name.replace(/\\/g, "/")).replace(/[^\w.-]/g, "_").replace(/^\.+/, "").slice(-100) || "picture.png";

/**
 * Reads a tool's starting picture from the chat's folder, to send it with the job.
 *
 * @param workspace - The chat's folder.
 * @param ref - The tool's input naming the picture (`[Attached: …]` or a path in the folder).
 * @returns The file to send, `too-large` past {@link MAX_SEND_BYTES}, or undefined when there is no such file there.
 */
export async function readSendFile(workspace: string | undefined, ref: unknown): Promise<SentFile | "too-large" | undefined> {
  const rel = attachedPath(ref);
  if (!workspace || !rel) return undefined;
  const file = resolve(workspace, rel);
  if (!inside(workspace, file)) return undefined;
  const st = await stat(file).catch(() => undefined);
  if (!st?.isFile()) return undefined;
  if (st.size > MAX_SEND_BYTES) return "too-large";
  return { name: safeName(rel), data: (await readFile(file)).toString("base64") };
}

/**
 * Checks a starting file another computer sent (`POST /api/devices/heavy-run`): a plain name and base64 data of at
 * most {@link MAX_SEND_BYTES}.
 *
 * @param raw - The request's `file`.
 * @returns Its safe name and bytes, or undefined when it is missing, empty, too large or not base64.
 */
export function parseSentFile(raw: unknown): { name: string; data: Buffer } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { name, data } = raw as { name?: unknown; data?: unknown };
  if (typeof name !== "string" || typeof data !== "string" || !data || data.length > MAX_SEND_B64) return undefined;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return undefined;
  const bytes = Buffer.from(data, "base64");
  return bytes.byteLength > 0 && bytes.byteLength <= MAX_SEND_BYTES ? { name: safeName(name), data: bytes } : undefined;
}

/** The kinds of file a heavy job may bring back into a chat folder (pictures, video, sound, 3D models). */
const BACK_FILE = /\.(png|jpe?g|webp|gif|mp4|webm|mov|wav|mp3|flac|ogg|glb|gltf|obj|fbx|stl|ply|usdz)$/i;

/** A result file's path as it may be written here: relative, plain characters, no `..`, a media kind. */
function safeRel(rel: unknown): string | undefined {
  if (typeof rel !== "string") return undefined;
  const clean = rel.replace(/\\/g, "/").replace(/^\.\/+/, "");
  if (clean.length > 200 || !/^[\w .()/-]+$/.test(clean) || clean.startsWith("/") || clean.split("/").some((p) => p === ".." || p === "") || !BACK_FILE.test(clean)) return undefined;
  return clean;
}

/** A progress report from another computer, kept to plain, small values. */
function cleanJob(p: unknown): JobProgress | undefined {
  if (!p || typeof p !== "object") return undefined;
  const { phase, step, steps, preview } = p as Record<string, unknown>;
  const int = (n: unknown) => (typeof n === "number" && Number.isInteger(n) && n >= 0 && n < 1e6 ? n : undefined);
  const out: JobProgress = {};
  if (typeof phase === "string" && phase) out.phase = phase.slice(0, 60);
  if (int(step) !== undefined) out.step = int(step);
  if (int(steps) !== undefined) out.steps = int(steps);
  if (typeof preview === "string" && preview.length <= 300_000 && /^data:image\/(jpeg|png|webp);base64,/.test(preview)) out.preview = preview;
  return Object.keys(out).length ? out : undefined;
}

/** Downloads one file from another computer, at most {@link MAX_FILE_BYTES}. */
async function fetchCapped(f: typeof fetch, url: string, authorization: string, name: string, signal: AbortSignal): Promise<{ data: Uint8Array; mime: string }> {
  const res = await f(url, { headers: { authorization }, signal });
  if (!res.ok) throw new Error(`Could not copy a file back from ${name} (${res.status}).`);
  if (Number(res.headers.get("content-length") ?? 0) > MAX_FILE_BYTES) throw new Error(`A file from ${name} is too large to copy back.`);
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.byteLength > MAX_FILE_BYTES) throw new Error(`A file from ${name} is too large to copy back.`);
  return { data, mime: res.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream" };
}

/** Copies assets another computer made into this computer's assets; returns their new ids. */
async function copyAssets(d: Pick<HeavyRouteDeps, "saveAsset">, f: typeof fetch, base: string, authorization: string, name: string, ids: unknown, signal: AbortSignal, max = MAX_FILES): Promise<string[] | undefined> {
  if (!Array.isArray(ids)) return undefined;
  const out: string[] = [];
  for (const id of ids.slice(0, max)) {
    if (!ASSET_ID.test(String(id))) continue;
    const { data, mime } = await fetchCapped(f, `${base}/api/assets/${id}`, authorization, name, signal);
    out.push(await d.saveAsset(data, mime, name));
  }
  return out;
}

/**
 * Copies the files a job made in its folder there (a 3D model) into this chat's folder, under the same path. A file
 * already there is never overwritten (the copy gets a number), and only media kinds are written.
 */
async function copyFiles(f: typeof fetch, base: string, authorization: string, name: string, jobId: string, files: unknown, workspace: string | undefined, signal: AbortSignal): Promise<string[] | undefined> {
  if (!Array.isArray(files) || !workspace) return undefined;
  const out: string[] = [];
  for (const [n, rel] of files.slice(0, MAX_FILES).entries()) {
    const clean = safeRel(rel);
    if (!clean) continue;
    const { data } = await fetchCapped(f, `${base}/api/devices/heavy-run/${jobId}/files/${n}`, authorization, name, signal);
    let dest = resolve(workspace, clean);
    if (!inside(workspace, dest)) continue;
    for (let i = 2; await stat(dest).then(() => true, () => false); i++) dest = resolve(workspace, clean.replace(/(\.[^./]+)$/, `-${i}$1`));
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, data);
    out.push(relative(workspace, dest).split("\\").join("/"));
  }
  return out;
}

/**
 * Copies what a job made on another computer into this computer (assets and chat folder) and swaps their ids, in the
 * text too. With `textAssets`, the assets the text names (a PBR set's maps) come back as well, outside `assetIds`.
 */
async function bringBack(d: HeavyRouteDeps, f: typeof fetch, base: string, authorization: string, name: string, jobId: string, r: ToolOutput, workspace: string | undefined, signal: AbortSignal, textAssets?: RegExp): Promise<ToolOutput> {
  const text = String(r.output ?? "").slice(0, 2000);
  const ids = Array.isArray(r.assetIds) ? r.assetIds.map(String).filter((id) => ASSET_ID.test(id)).slice(0, MAX_FILES) : undefined;
  const assetIds = await copyAssets(d, f, base, authorization, name, ids, signal);
  const swap = new Map<string, string>();
  ids?.forEach((id, i) => assetIds?.[i] && swap.set(id, assetIds[i]));
  if (textAssets) {
    const named = [...new Set([...text.matchAll(new RegExp(textAssets.source, "g"))].map((m) => m[1] ?? ""))].filter((id) => ASSET_ID.test(id) && !swap.has(id));
    const copied = (await copyAssets(d, f, base, authorization, name, named.slice(0, MAX_TEXT_ASSETS), signal, MAX_TEXT_ASSETS)) ?? [];
    named.forEach((id, i) => copied[i] && swap.set(id, copied[i]));
  }
  // Only whole ids are swapped (an id never matches inside a longer one).
  const output = swap.size ? text.replace(/[\w-]+/g, (w) => swap.get(w) ?? w) : text;
  const videoIds = await copyAssets(d, f, base, authorization, name, r.videoIds, signal);
  const audioIds = await copyAssets(d, f, base, authorization, name, r.audioIds, signal);
  const files = await copyFiles(f, base, authorization, name, jobId, r.files, workspace, signal);
  return {
    output: `Made on ${name}, the user's other computer (heavy work does not run on this one now); the user can see it here.${files?.length ? ` Saved here as ${files.join(", ")}.` : ""} ${output}`,
    ...(assetIds?.length ? { assetIds } : {}),
    ...(videoIds?.length ? { videoIds } : {}),
    ...(audioIds?.length ? { audioIds } : {}),
    ...(files?.length ? { files } : {}),
    ...(typeof r.promptUsed === "string" ? { promptUsed: r.promptUsed.slice(0, 2000) } : {}),
  };
}

/**
 * Puts the laptop guard in front of the heavy tools in `tools` (changed in place, so a tool that holds another, such as
 * the textures tool holding `generate_image`, gets the guard too).
 *
 * @param tools - The media tools.
 * @param d - The guard's dependencies; without them the tools stay as they are (tests, a computer without My devices).
 * @param runsHere - Whether a tool's work would run on this computer at all (false for a cloud picture model or a model
 *   on another computer's connection, which the guard leaves alone). Default: always.
 */
export function guardHeavyTools(tools: AgentTool[], d: HeavyRouteDeps | undefined, runsHere: (tool: string) => boolean = () => true): void {
  if (!d) return;
  for (const tool of tools) {
    const spec = HEAVY_TOOLS[tool.spec.name];
    if (!spec) continue;
    const name = tool.spec.name;
    const run = tool.run.bind(tool);
    tool.run = async (input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput> => {
      if (!runsHere(name)) return run(input, ctx);
      // The chat's own computer choice (Conversation.runOn); a refused one is said in the result, never dropped silently.
      const lang = /[\u05d0-\u05ea]/.test(ctx.lastUser ?? "") ? "he" : "en";
      const t = await d.target({ kind: spec.kind }, cleanRunChoice(ctx.runOn)).catch(() => undefined);
      if (!t) return { output: lang === "he"
        ? "לא הופעל: לא ניתן לבדוק אם מחשב יכול להריץ את העבודה בבטחה. נסו שוב. Tell the user this."
        : "Not run: KesherAI could not check which computer can safely run this job. Ask the user to try again." };
      const note = choiceNote(t, lang);
      if (note) ctx.progress?.(note);
      const say = (r: ToolOutput): ToolOutput => (note ? { ...r, output: `${note} Tell the user this.\n${r.output}` } : r);
      if (mayRunHere(t)) return say(await run(input, ctx));
      const peer = !ctx.forwardedHeavyJob && t.target === "peer" && t.id ? d.peer(t.id) : undefined;
      const tell = " Tell the user this; do not try another way to make it on this computer.";
      if (!peer || !spec.forward) return say({ output: heavyRefusal({ ...t, target: "none" }, spec.kind, lang) + tell });
      let file: SentFile | undefined;
      if (spec.file) {
        const read = await readSendFile(ctx.workspace, input[spec.file]);
        if (read === "too-large") return say({ output: heavyRefusal({ ...t, name: peer.name }, spec.kind, lang) + tell });
        if (!read) return say({ output: `No picture at ${attachedPath(input[spec.file])}. Ask the user to attach it.` });
        file = read;
      }
      ctx.progress?.(`Sending to ${peer.name}…`);
      try {
        return say(await runOnPeer(d, peer, name, input, ctx.signal, {
          ...(file ? { file } : {}),
          ...(ctx.workspace ? { workspace: ctx.workspace } : {}),
          onProgress: (text) => ctx.progress?.(text),
          onJob: (p) => ctx.jobProgress?.(p),
        }));
      } catch (err) {
        if (ctx.signal.aborted) throw err;
        const detail = (err as Error).message;
        return say({ output: lang === "he"
          ? `לא הופעל: השליחה אל ${peer.name} נכשלה (${detail}). ${whyNotHere(t, lang)}. נסו שוב או פתחו את KesherAI ב-${peer.name}. Tell the user this.`
          : `Not run: sending it to ${peer.name} failed (${detail}), and it does not run on this computer because ${whyNotHere(t, lang)}. Tell the user, and that they can try again or open KesherAI on ${peer.name}.` });
      }
    };
  }
}

/**
 * Whether a job may run on this computer after all: when the router says here, and also when only graphics memory is
 * short and no other computer can take it (a computer without a big graphics card, or one whose card was not read,
 * still makes pictures slowly, as before the guard). On battery it never may.
 *
 * @param t - The router's answer.
 */
export function mayRunHere(t: Pick<JobTarget, "target"> & Partial<Pick<JobTarget, "reason">>): boolean {
  return t.target === "here" || (t.target === "none" && t.reason === "low-vram");
}

/** How a job running here reports its progress to its sender. */
export interface JobReport {
  progress(text: string): void;
  job(p: JobProgress): void;
}

/** One job another computer sent here. */
interface HeavyJob {
  tool: string;
  state: "running" | "done" | "error";
  result?: ToolOutput;
  error?: string;
  ac: AbortController;
  endedAt?: number;
  progress?: string;
  job?: JobProgress;
  tick: number;
  /** The job's own folder (its starting picture and the files it makes), deleted with the job. */
  folder?: string;
}

/** Most jobs other computers may run here at once. */
const MAX_RUNNING = 4;

/**
 * The jobs other computers sent to this one (`/api/devices/heavy-run`): each runs once, its answer and progress are kept
 * for ten minutes after it ends for the sender to collect, and a Stop on the sender cancels it.
 */
export class HeavyJobs {
  private readonly jobs = new Map<string, HeavyJob>();

  /** @param keepMs - How long an ended job's answer is kept (ms). */
  constructor(private readonly keepMs = 10 * 60_000) {}

  /** Whether as many jobs as may run here are running now. */
  busy(): boolean {
    this.prune();
    return [...this.jobs.values()].filter((j) => j.state === "running").length >= MAX_RUNNING;
  }

  /**
   * Starts a job.
   *
   * @param tool - The tool's name.
   * @param run - Runs it with the job's abort signal and its progress reports.
   * @param folder - The job's own folder, deleted when the job is forgotten.
   * @returns The job's id, or undefined when too many are already running.
   */
  start(tool: string, run: (signal: AbortSignal, report: JobReport) => Promise<ToolOutput>, folder?: string): string | undefined {
    if (this.busy()) return undefined;
    const id = randomUUID();
    const job: HeavyJob = { tool, state: "running", ac: new AbortController(), tick: 0, ...(folder ? { folder } : {}) };
    this.jobs.set(id, job);
    const report: JobReport = {
      progress: (text) => Object.assign(job, { progress: String(text).slice(-300), tick: job.tick + 1 }),
      job: (p) => Object.assign(job, { job: p, tick: job.tick + 1 }),
    };
    void run(job.ac.signal, report).then(
      (result) => Object.assign(job, { state: "done", result, endedAt: Date.now() }),
      (err: Error) => Object.assign(job, { state: "error", error: String(err?.message ?? err).slice(0, 1000), endedAt: Date.now() }),
    );
    return id;
  }

  /**
   * A job's state and progress, for its sender.
   *
   * @param id - The job's id.
   */
  get(id: string): RemoteJob | undefined {
    this.prune();
    const j = this.jobs.get(id);
    if (!j) return undefined;
    return {
      state: j.state,
      tick: j.tick,
      ...(j.result ? { result: j.result } : {}),
      ...(j.error ? { error: j.error } : {}),
      ...(j.progress ? { progress: j.progress } : {}),
      ...(j.job ? { job: j.job } : {}),
    };
  }

  /**
   * The `n`th file a finished job made in its folder (`result.files`), for its sender to copy back.
   *
   * @param id - The job's id.
   * @param n - The file's place in `result.files`.
   * @returns Its full path, or undefined when there is no such file inside the job's folder.
   */
  file(id: string, n: number): string | undefined {
    const j = this.jobs.get(id);
    const rel = j?.state === "done" && j.folder && Number.isInteger(n) && n >= 0 ? safeRel(j.result?.files?.[n]) : undefined;
    if (!rel || !j?.folder) return undefined;
    const full = join(j.folder, rel);
    return inside(j.folder, full) ? full : undefined;
  }

  /**
   * Stops a job (its sender pressed Stop).
   *
   * @param id - The job's id.
   * @returns Whether there was such a job.
   */
  cancel(id: string): boolean {
    const j = this.jobs.get(id);
    if (!j) return false;
    j.ac.abort();
    return true;
  }

  private prune(now = Date.now()): void {
    for (const [id, j] of this.jobs) {
      if (!j.endedAt || now - j.endedAt <= this.keepMs) continue;
      this.jobs.delete(id);
      if (j.folder) void rm(j.folder, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
