import type { ConnectorJob, ConnectorJobKind } from "@kesher/shared";

/**
 * The picture, sound, video and 3D jobs of the PC's ComfyUI for the Claude connector's "Model jobs" view (`jobs` and
 * `job-action`, hub-connector.ts): what runs, waits and finished lately, with Cancel and Retry.
 *
 * Only ComfyUI's own local HTTP API is used (`/queue`, `/history`, `/interrupt`, `/prompt`), and only when ComfyUI is
 * already up: reading never starts it, and a retry never loads a model by itself. The files a job made never leave
 * the PC (the hub carries text only), so the rows name them but carry no picture.
 */

/** How many finished jobs one reading asks ComfyUI for. */
const HISTORY_MAX = 20;

/** A short wait: ComfyUI is on this computer, so a slow answer means it is busy or gone. */
const WAIT_MS = 2500;

/** A prompt id as the connector accepts it (also what ComfyUI makes: a UUID). */
const ID = /^[\w-]{1,64}$/;

/** The ComfyUI address and the fetch to use (injectable for tests). */
export interface ComfyJobsEnv {
  /** ComfyUI's base URL (`ComfyManager.status().url`), or undefined while it is not up. */
  url: () => string | undefined;
  get?: typeof fetch;
  /** kesherd's reading of the list (its JSON text), when it gives one; only reading asks it. */
  kesherd?: (url: string) => Promise<string | undefined>;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});

/** The file kinds by extension, from the files a job's outputs name. */
const BY_EXT: ReadonlyArray<[RegExp, ConnectorJobKind]> = [
  [/\.(png|jpe?g|webp|bmp)$/i, "image"],
  [/\.(mp4|webm|mkv|mov|gif|webp)$/i, "video"],
  [/\.(wav|mp3|flac|ogg|opus|m4a)$/i, "audio"],
  [/\.(glb|gltf|obj|ply|stl|fbx)$/i, "model3d"],
];

/** Every output file name of a history entry (`outputs` of each node: images, gifs, audio, 3D…). */
function outputFiles(outputs: unknown): string[] {
  const files: string[] = [];
  for (const node of Object.values(rec(outputs))) {
    for (const list of Object.values(rec(node))) {
      if (!Array.isArray(list)) continue;
      for (const f of list) {
        const name = rec(f).filename;
        if (typeof name === "string" && name) files.push(name);
      }
    }
  }
  return files;
}

/**
 * What a job makes: from its file names (a clip or sound beats a picture, since a video job also saves a preview
 * frame), `other` when there are none.
 *
 * @param files - The output file names.
 */
export function jobKindOf(files: readonly string[]): ConnectorJobKind {
  const kinds = new Set(files.map((f) => BY_EXT.find(([re]) => re.test(f))?.[1]).filter((k): k is ConnectorJobKind => !!k));
  // An animated .webp or .gif also matches "image": a job with only those is a clip, but one with a .png is a picture.
  for (const k of ["model3d", "video", "audio", "image"] as const) if (kinds.has(k)) return k;
  return "other";
}

/**
 * The prompt text of a graph (API format: node id to `{ class_type, inputs }`): the first text-like string input of
 * a text-encode or prompt node, else any `text`/`prompt`/`tags` string.
 *
 * @param graph - The graph ComfyUI keeps in its queue and history.
 * @returns The text on one line, or "".
 */
export function jobTitleOf(graph: unknown): string {
  const nodes = Object.values(rec(graph)).map(rec);
  const pick = (only: (n: Rec) => boolean): string => {
    for (const n of nodes) {
      if (!only(n)) continue;
      const inputs = rec(n.inputs);
      for (const key of ["text", "prompt", "tags", "positive_prompt"]) {
        const v = inputs[key];
        if (typeof v === "string" && v.trim()) return v;
      }
    }
    return "";
  };
  const text = pick((n) => /TextEncode|Prompt/i.test(String(n.class_type))) || pick(() => true);
  return text.replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, 100);
}

/** One queue entry `[number, prompt_id, graph, extra, outputs]`. */
function queueRow(entry: unknown, state: "running" | "waiting"): ConnectorJob | undefined {
  if (!Array.isArray(entry)) return undefined;
  const id = entry[1];
  if (typeof id !== "string" || !ID.test(id)) return undefined;
  return { jobId: id, kind: "other", state, title: jobTitleOf(entry[2]), canRetry: false };
}

/** One history entry: done, failed (an `execution_error` message) or cancelled (`execution_interrupted`). */
function historyRow(id: string, h: Rec): ConnectorJob | undefined {
  if (!ID.test(id)) return undefined;
  const files = outputFiles(h.outputs);
  const status = rec(h.status);
  const messages = Array.isArray(status.messages) ? status.messages : [];
  const find = (type: string) => messages.find((m) => Array.isArray(m) && m[0] === type) as unknown[] | undefined;
  const failed = find("execution_error");
  const cancelled = find("execution_interrupted");
  const state = cancelled ? "cancelled" : failed || status.status_str === "error" ? "failed" : "done";
  const error = failed ? String(rec(failed[1]).exception_message ?? "").replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, 160) : "";
  const graph = Array.isArray(h.prompt) ? h.prompt[2] : undefined;
  const first = files[0];
  return {
    jobId: id,
    kind: jobKindOf(files),
    state,
    title: jobTitleOf(graph),
    ...(files.length ? { outputs: files.length, ...(first ? { firstFile: first } : {}) } : {}),
    ...(error ? { error } : {}),
    ...(graph && typeof graph === "object" ? { canRetry: true } : {}),
  };
}

async function getJson(base: string, path: string, get: typeof fetch): Promise<Rec | undefined> {
  const r = await get(`${base}${path}`, { signal: AbortSignal.timeout(WAIT_MS) }).catch(() => undefined);
  return r?.ok ? ((await r.json().catch(() => undefined)) as Rec | undefined) : undefined;
}

/**
 * The jobs ComfyUI knows now: running first, then waiting, then the finished ones, newest first.
 *
 * @param env - Where ComfyUI is.
 * @returns The rows, or undefined when ComfyUI is not up (nothing is started to find out).
 */
export async function readComfyJobs(env: ComfyJobsEnv): Promise<ConnectorJob[] | undefined> {
  const base = env.url();
  if (!base) return undefined;
  const moved = await env.kesherd?.(base);
  if (moved !== undefined) {
    const rows: unknown = JSON.parse(moved);
    if (Array.isArray(rows)) return rows as ConnectorJob[];
  }
  const get = env.get ?? fetch;
  const [queue, history] = await Promise.all([getJson(base, "/queue", get), getJson(base, `/history?max_items=${HISTORY_MAX}`, get)]);
  if (!queue && !history) return undefined;
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  const live = [
    ...list(queue?.queue_running).map((e) => queueRow(e, "running")),
    ...list(queue?.queue_pending).map((e) => queueRow(e, "waiting")),
  ].filter((j): j is ConnectorJob => !!j);
  const seen = new Set(live.map((j) => j.jobId));
  // History is an object keyed by prompt id, oldest first: the newest comes first in the view.
  const done = Object.entries(rec(history))
    .reverse()
    .filter(([id]) => !seen.has(id))
    .map(([id, h]) => historyRow(id, rec(h)))
    .filter((j): j is ConnectorJob => !!j);
  return [...live, ...done];
}

/** What a job action answers (a short line, as the other connector actions do). */
export interface ComfyJobResult {
  ok: boolean;
  text: string;
}

/**
 * Stops a job: a waiting one leaves the queue, the running one is interrupted. A finished job has nothing to stop.
 *
 * @param env - Where ComfyUI is.
 * @param id - The job (prompt id) from {@link readComfyJobs}.
 */
export async function cancelComfyJob(env: ComfyJobsEnv, id: string): Promise<ComfyJobResult> {
  const base = env.url();
  if (!base) return { ok: false, text: "ComfyUI is not running on this PC." };
  const get = env.get ?? fetch;
  const queue = await getJson(base, "/queue", get);
  const has = (v: unknown) => (Array.isArray(v) ? v : []).some((e) => Array.isArray(e) && e[1] === id);
  const post = (path: string, body: unknown) => get(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(WAIT_MS) }).catch(() => undefined);
  if (has(queue?.queue_pending)) {
    const r = await post("/queue", { delete: [id] });
    return r?.ok ? { ok: true, text: "Taken out of ComfyUI's queue." } : { ok: false, text: "ComfyUI did not take it out of the queue." };
  }
  if (has(queue?.queue_running)) {
    const r = await post("/interrupt", { prompt_id: id });
    return r?.ok ? { ok: true, text: "Stopping the running job." } : { ok: false, text: "ComfyUI did not stop the job." };
  }
  return { ok: false, text: "That job is not running or waiting any more." };
}

/**
 * Runs a finished, failed or cancelled job's graph again, only while ComfyUI is up and no game blocks local work.
 * It queues the same graph (a new seed is the graph's own business: a "randomize" node picks one itself).
 *
 * @param env - Where ComfyUI is.
 * @param id - The job (prompt id).
 * @param blocked - Why local work must not start now (a game runs), or undefined.
 */
export async function retryComfyJob(env: ComfyJobsEnv, id: string, blocked?: () => string | undefined): Promise<ComfyJobResult> {
  const base = env.url();
  if (!base) return { ok: false, text: "ComfyUI is not running on this PC; start it in KesherAI first." };
  const why = blocked?.();
  if (why) return { ok: false, text: why };
  const get = env.get ?? fetch;
  const history = await getJson(base, `/history/${encodeURIComponent(id)}`, get);
  const graph = Array.isArray(rec(history?.[id]).prompt) ? (rec(history?.[id]).prompt as unknown[])[2] : undefined;
  if (!graph || typeof graph !== "object") return { ok: false, text: "ComfyUI no longer has that job's graph." };
  const r = await get(`${base}/prompt`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: graph }), signal: AbortSignal.timeout(WAIT_MS) }).catch(() => undefined);
  return r?.ok ? { ok: true, text: "Queued the same job again." } : { ok: false, text: "ComfyUI refused the job." };
}
