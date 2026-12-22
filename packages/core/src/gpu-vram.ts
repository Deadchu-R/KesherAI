import { execFile } from "node:child_process";

/**
 * Light/heavy GPU profile switching: how much video memory each process holds (read from NVML through `nvidia-smi`,
 * which ships with the driver, so nothing is installed) and ComfyUI's `/free`, which is only sent when ComfyUI's
 * queue is empty. Freeing while a job runs or waits would pull the model out from under it.
 */

/** One process holding video memory. */
export interface GpuProcessVram {
  pid: number;
  name: string;
  /** MiB used, or undefined when the driver does not report it (`[N/A]`, common under Windows WDDM). */
  usedMiB: number | undefined;
}

/** Runs nvidia-smi with the arguments and gives its output (injectable for tests). */
export type SmiRunner = (args: string[]) => Promise<string>;

/** nvidia-smi answers in tens of milliseconds; this is the most we wait for one reading. */
const SMI_TIMEOUT_MS = 100;

const runSmi: SmiRunner = (args) =>
  new Promise((resolve, reject) => {
    execFile("nvidia-smi", args, { timeout: SMI_TIMEOUT_MS, windowsHide: true }, (err, out) => (err ? reject(err) : resolve(out)));
  });

/**
 * Reads the per-process video memory.
 *
 * @param run - The nvidia-smi runner (tests pass a fake).
 * @returns The processes, or an empty list when there is no NVIDIA driver or it did not answer in time.
 */
export async function pollProcessVram(run: SmiRunner = runSmi): Promise<GpuProcessVram[]> {
  let out: string;
  try {
    out = await run(["--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader,nounits"]);
  } catch {
    return [];
  }
  const rows: GpuProcessVram[] = [];
  for (const line of out.split(/\r?\n/)) {
    const [pid, name, mem] = line.split(",").map((s) => s.trim());
    if (!pid || !/^\d+$/.test(pid)) continue;
    rows.push({ pid: Number(pid), name: name ?? "", usedMiB: mem && /^\d+(\.\d+)?$/.test(mem) ? Number(mem) : undefined });
  }
  return rows;
}

/** The result of asking ComfyUI to free its models. */
export interface ComfyFreeResult {
  /** True only when `/free` was sent and ComfyUI accepted it. */
  freed: boolean;
  /** Why it was not freed. */
  reason?: "busy" | "unreachable" | "refused";
}

const WAIT_MS = 2500;

/**
 * Asks ComfyUI to unload its models and free memory (`POST /free`), but only when its queue is empty. A queue that
 * cannot be read counts as busy: `/free` is never sent on a guess.
 *
 * @param base - ComfyUI's base URL.
 * @param get - The fetch to use (injectable for tests).
 */
export async function freeComfyVram(base: string, get: typeof fetch = fetch): Promise<ComfyFreeResult> {
  let q: { queue_running?: unknown; queue_pending?: unknown };
  try {
    const r = await get(`${base}/queue`, { signal: AbortSignal.timeout(WAIT_MS) });
    if (!r.ok) return { freed: false, reason: "unreachable" };
    q = (await r.json()) as typeof q;
  } catch {
    return { freed: false, reason: "unreachable" };
  }
  const empty = (v: unknown) => Array.isArray(v) && v.length === 0;
  if (!empty(q.queue_running) || !empty(q.queue_pending)) return { freed: false, reason: "busy" };
  try {
    const r = await get(`${base}/free`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(WAIT_MS) });
    return r.ok ? { freed: true } : { freed: false, reason: "refused" };
  } catch {
    return { freed: false, reason: "unreachable" };
  }
}
