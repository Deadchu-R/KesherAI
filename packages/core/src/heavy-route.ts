import { randomUUID } from "node:crypto";
import type { AgentTool, ToolContext, ToolOutput } from "@kesher/agent";
import { HEAVY_DEFAULT_VRAM_MB, type JobKind, type JobNeed, type JobTarget } from "./device-profile.js";

/**
 * The laptop guard for the picture, video and music runners (CH-15, after device-profile.ts): before a heavy chat tool
 * runs on this computer it asks `Devices.target`. Here: it runs as before. Another of the user's computers: the job is
 * sent there whole (`POST /api/devices/heavy-run` on that computer, polled until done) and the pictures, videos or
 * sounds it made are copied back into this computer's assets, so the chat shows them as if made here. Nowhere: on
 * battery the tool says so in plain words and runs nothing (heavy work never runs on a laptop on battery); short of
 * graphics memory with no stronger computer online it runs here as before ({@link mayRunHere}), slowly.
 *
 * Only tools whose input is text are sent across (a prompt, sizes, a length). Tools that start from a picture of this
 * computer (`animate_picture`, `make_3d`) refuse instead, naming the computer that could run them.
 */

/** The heavy chat tools, the kind of job each one is, and whether it may be sent to another computer. */
export const HEAVY_TOOLS: Readonly<Record<string, { kind: JobKind; forward: boolean }>> = {
  generate_image: { kind: "image", forward: true },
  generate_video: { kind: "video", forward: true },
  animate_picture: { kind: "video", forward: false },
  make_music: { kind: "music", forward: true },
  make_sound: { kind: "music", forward: true },
  make_3d: { kind: "3d", forward: false },
};

/** Another computer of the user's, with the address and key this computer reaches it with. Never sent to a page. */
export interface PeerAddress {
  name: string;
  url: string;
  token: string;
}

/** What the guard needs from "My devices". */
export interface HeavyRouteDeps {
  /** Where a job runs now (`Devices.target`). */
  target(job: JobNeed): Promise<JobTarget>;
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
 * @param t - The router's answer (its `reason` is `battery` or `low-vram`).
 * @param lang - `he` or `en`.
 */
export function whyNotHere(t: Pick<JobTarget, "reason">, lang: "he" | "en"): string {
  const gb = Math.round(HEAVY_DEFAULT_VRAM_MB / 1024);
  if (t.reason === "battery") return lang === "he" ? "המחשב הזה על סוללה, ועבודה כבדה לא רצה על מחשב נייד על סוללה" : "this computer is on battery, and heavy work never runs on a laptop on battery";
  return lang === "he" ? `למחשב הזה אין מספיק זיכרון גרפי (צריך לפחות ${gb} GB)` : `this computer does not have enough graphics memory (it needs at least ${gb} GB)`;
}

/**
 * The message when a heavy job runs nowhere now, or cannot be sent to the computer that could run it.
 *
 * @param t - The router's answer (`none`, or `peer` for a tool that cannot be sent).
 * @param kind - The job's kind.
 * @param lang - `he` or `en`.
 */
export function heavyRefusal(t: Pick<JobTarget, "target" | "reason" | "name">, kind: JobKind, lang: "he" | "en"): string {
  const what = KIND_WORDS[kind][lang];
  const why = whyNotHere(t, lang);
  if (t.target === "peer" && t.name) {
    return lang === "he"
      ? `לא הופעל: ${what} — ${why}. ${t.name} יכול להריץ את זה, אבל העבודה הזו מתחילה מקובץ שעל המחשב הזה: פתחו את KesherAI ב-${t.name} ובקשו שם.`
      : `Not run: ${what}: ${why}. ${t.name} can run it, but this job starts from a file on this computer: open KesherAI on ${t.name} and ask there.`;
  }
  const fix = t.reason === "battery"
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
}

/**
 * Runs one heavy tool on another computer: starts the job there, looks at it until it ends (a video takes minutes,
 * longer than one request may stay open), and copies what it made into this computer's assets. Stop cancels it
 * there too.
 *
 * @param d - The guard's dependencies.
 * @param peer - The computer to run it on.
 * @param tool - The tool's name (one of {@link HEAVY_TOOLS} that may be sent).
 * @param input - The tool's input (only text and numbers are sent; a download is never started from here).
 * @param signal - The user's Stop.
 * @returns The tool's result with this computer's asset ids.
 */
export async function runOnPeer(d: HeavyRouteDeps, peer: PeerAddress, tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutput> {
  const f = d.fetch ?? fetch;
  const base = peer.url.replace(/\/+$/, "");
  const headers = { authorization: `Bearer ${peer.token}`, "content-type": "application/json" };
  const call = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const res = await f(`${base}${path}`, { ...init, headers, signal });
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new Error(body.error ?? `${peer.name} answered ${res.status}`);
    return body;
  };
  const { id } = await call<{ id: string }>("/api/devices/heavy-run", { method: "POST", body: JSON.stringify({ tool, input: forwardInput(input) }) });
  if (!ASSET_ID.test(String(id))) throw new Error(`${peer.name} gave no job id`);
  const stop = () => void f(`${base}/api/devices/heavy-run/${id}`, { method: "DELETE", headers }).catch(() => undefined);
  signal.addEventListener("abort", stop, { once: true });
  try {
    let job: RemoteJob;
    for (;;) {
      job = await call<RemoteJob>(`/api/devices/heavy-run/${id}`);
      if (job.state !== "running") break;
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, d.pollMs ?? 2000);
        signal.addEventListener("abort", () => (clearTimeout(t), reject(new Error("Stopped."))), { once: true });
      });
    }
    if (job.state === "error" || !job.result) throw new Error(job.error ?? `${peer.name} finished without a result`);
    return await bringBack(d, f, base, headers, peer.name, job.result, signal);
  } finally {
    signal.removeEventListener("abort", stop);
  }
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

/** Copies the files a job made on another computer into this computer's assets and swaps their ids. */
async function bringBack(d: HeavyRouteDeps, f: typeof fetch, base: string, headers: Record<string, string>, name: string, r: ToolOutput, signal: AbortSignal): Promise<ToolOutput> {
  const copy = async (ids?: string[]) => {
    if (!Array.isArray(ids)) return undefined;
    const out: string[] = [];
    for (const id of ids.slice(0, MAX_FILES)) {
      if (!ASSET_ID.test(String(id))) continue;
      const res = await f(`${base}/api/assets/${id}`, { headers: { authorization: headers.authorization! }, signal });
      if (!res.ok) throw new Error(`Could not copy a file back from ${name} (${res.status}).`);
      const size = Number(res.headers.get("content-length") ?? 0);
      if (size > MAX_FILE_BYTES) throw new Error(`A file from ${name} is too large to copy back.`);
      const data = new Uint8Array(await res.arrayBuffer());
      if (data.byteLength > MAX_FILE_BYTES) throw new Error(`A file from ${name} is too large to copy back.`);
      out.push(await d.saveAsset(data, res.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream", name));
    }
    return out;
  };
  const [assetIds, videoIds, audioIds] = [await copy(r.assetIds), await copy(r.videoIds), await copy(r.audioIds)];
  return {
    output: `Made on ${name}, the user's other computer (heavy work does not run on this one now); the user can see it here. ${String(r.output ?? "").slice(0, 2000)}`,
    ...(assetIds?.length ? { assetIds } : {}),
    ...(videoIds?.length ? { videoIds } : {}),
    ...(audioIds?.length ? { audioIds } : {}),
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
      const t = await d.target({ kind: spec.kind }).catch((): JobTarget => ({ target: "here", reason: "fits", heavy: true }));
      if (mayRunHere(t)) return run(input, ctx);
      const peer = t.target === "peer" && t.id ? d.peer(t.id) : undefined;
      if (!peer || !spec.forward) return { output: heavyRefusal(peer ? t : { ...t, target: "none" }, spec.kind, "en") + " Tell the user this; do not try another way to make it on this computer." };
      ctx.progress?.(`Sending to ${peer.name}…`);
      try {
        return await runOnPeer(d, peer, name, input, ctx.signal);
      } catch (err) {
        if (ctx.signal.aborted) throw err;
        return { output: `Not run: sending it to ${peer.name} failed (${(err as Error).message}), and it does not run on this computer because ${whyNotHere(t, "en")}. Tell the user, and that they can try again or open KesherAI on ${peer.name}.` };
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
export function mayRunHere(t: Pick<JobTarget, "target" | "reason">): boolean {
  return t.target === "here" || (t.target === "none" && t.reason === "low-vram");
}

/** One job another computer sent here. */
interface HeavyJob {
  tool: string;
  state: "running" | "done" | "error";
  result?: ToolOutput;
  error?: string;
  ac: AbortController;
  endedAt?: number;
}

/**
 * The jobs other computers sent to this one (`/api/devices/heavy-run`): each runs once, its answer is kept for ten
 * minutes after it ends for the sender to collect, and a Stop on the sender cancels it.
 */
export class HeavyJobs {
  private readonly jobs = new Map<string, HeavyJob>();

  /** @param keepMs - How long an ended job's answer is kept (ms). */
  constructor(private readonly keepMs = 10 * 60_000) {}

  /**
   * Starts a job.
   *
   * @param tool - The tool's name.
   * @param run - Runs it with the job's abort signal.
   * @returns The job's id, or undefined when too many are already running.
   */
  start(tool: string, run: (signal: AbortSignal) => Promise<ToolOutput>): string | undefined {
    this.prune();
    if ([...this.jobs.values()].filter((j) => j.state === "running").length >= 4) return undefined;
    const id = randomUUID();
    const job: HeavyJob = { tool, state: "running", ac: new AbortController() };
    this.jobs.set(id, job);
    void run(job.ac.signal).then(
      (result) => Object.assign(job, { state: "done", result, endedAt: Date.now() }),
      (err: Error) => Object.assign(job, { state: "error", error: String(err?.message ?? err).slice(0, 1000), endedAt: Date.now() }),
    );
    return id;
  }

  /**
   * A job's state, for its sender.
   *
   * @param id - The job's id.
   */
  get(id: string): RemoteJob | undefined {
    const j = this.jobs.get(id);
    if (!j) return undefined;
    return { state: j.state, ...(j.result ? { result: j.result } : {}), ...(j.error ? { error: j.error } : {}) };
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
    for (const [id, j] of this.jobs) if (j.endedAt && now - j.endedAt > this.keepMs) this.jobs.delete(id);
  }
}
