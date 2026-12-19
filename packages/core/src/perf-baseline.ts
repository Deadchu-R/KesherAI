import { execFile } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { dirname, join } from "node:path";
import { loopLagSnapshot } from "./perf-monitor.js";

/**
 * The performance baseline taken before the Rust daemon (kesherd) replaces the provider router and the llama.cpp
 * lifecycle (decision 19.12): memory of every KesherAI process, event-loop lag p50/p95, time to first token, tokens per
 * second, model load/unload time, startup time and how often the server was busy. One run is saved with the version;
 * the "Performance: before vs after" view (Settings, phone, connector) shows the baseline next to the latest run.
 * Numbers only: no paths, ids or text.
 */

/** One process in the memory list. */
export interface PerfProcess {
  /** The program's name (`KesherAI.exe`, `llama-server`…), never a path. */
  name: string;
  /** Resident memory (MB). */
  rssMb: number;
}

/** What one measuring run saw. */
export interface PerfRun {
  /** The KesherAI version that was measured. */
  version: string;
  /** When the run ended (epoch ms). */
  at: number;
  /** Every KesherAI process found (the server's own first). */
  processes: PerfProcess[];
  /** All of them together (MB). */
  totalRssMb: number;
  /** The main process' event-loop delay in the measured window (ms). */
  loop: { p50: number; p95: number; max: number; windowMs: number };
  /** How long the app took from process start to listening (ms), or undefined when not known. */
  startupMs?: number;
  /** How many sample windows passed the busy threshold since the app started, and for how long it has run (s). */
  busy: { windows: number; uptimeS: number };
  /** The local model; absent when none is loaded. */
  model?: { ttftMs?: number; tokensPerSec?: number; loadMs?: number; unloadMs?: number };
}

/** The saved file: the baseline and the latest runs (newest last). */
export interface PerfFile {
  baseline?: PerfRun;
  runs: PerfRun[];
}

const KEEP_RUNS = 10;
let listeningAtMs: number | undefined;

/** Call once when the server starts listening: the startup time is the process' age at that moment. */
export function noteListening(): void {
  listeningAtMs ??= Math.round(process.uptime() * 1000);
}

/** @returns How long the app took to start listening (ms), or undefined before that. */
export function startupMs(): number | undefined {
  return listeningAtMs;
}

/** Where the numbers are saved. */
export function perfFilePath(root: string): string {
  return join(root, "perf-baseline.json");
}

/**
 * Reads the saved file.
 *
 * @param root - The data folder.
 * @returns The file, or an empty one when missing or broken.
 */
export async function readPerfFile(root: string): Promise<PerfFile> {
  try {
    const j = JSON.parse(await readFile(perfFilePath(root), "utf8")) as Partial<PerfFile>;
    return { ...(j.baseline ? { baseline: j.baseline } : {}), runs: Array.isArray(j.runs) ? j.runs.slice(-KEEP_RUNS) : [] };
  } catch {
    return { runs: [] };
  }
}

/**
 * Saves a run: as the baseline, or as the newest "current" run.
 *
 * @param root - The data folder.
 * @param run - The run.
 * @param as - `baseline` replaces the baseline; `current` is added to the list.
 * @returns The file after saving.
 */
export async function savePerfRun(root: string, run: PerfRun, as: "baseline" | "current"): Promise<PerfFile> {
  const file = await readPerfFile(root);
  if (as === "baseline") file.baseline = run;
  else file.runs = [...file.runs, run].slice(-KEEP_RUNS);
  const path = perfFilePath(root);
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(file, null, 2));
  await rename(tmp, path);
  return file;
}

/**
 * The p50/p95/max of the event-loop delay over a window.
 *
 * @param windowMs - How long to watch.
 * @returns Milliseconds, rounded to 0.1.
 */
export async function measureLoop(windowMs = 3000): Promise<PerfRun["loop"]> {
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  await new Promise((r) => setTimeout(r, windowMs));
  h.disable();
  const ms = (ns: number): number => Math.round(ns / 1e5) / 10;
  return { p50: ms(h.percentile(50)), p95: ms(h.percentile(95)), max: ms(h.max), windowMs };
}

/**
 * Parses a process list into the KesherAI processes (pure, so it is tested without a real list).
 *
 * @param lines - One `name,rssKb` pair per line.
 * @returns Matching processes with their memory, biggest first.
 */
export function pickProcesses(lines: string[]): PerfProcess[] {
  const out: PerfProcess[] = [];
  for (const line of lines) {
    const m = /^"?([^",]+?)"?,\s*"?([\d.,\s]+?)(?:\s*K)?"?$/i.exec(line.trim());
    if (!m) continue;
    const name = (m[1] ?? "").split(/[\\/]/).pop() ?? "";
    if (!/kesher|llama-server|sd-server|comfy/i.test(name)) continue;
    const kb = Number((m[2] ?? "").replace(/[^\d]/g, ""));
    if (Number.isFinite(kb) && kb > 0) out.push({ name, rssMb: Math.round(kb / 1024) });
  }
  return out.sort((a, b) => b.rssMb - a.rssMb);
}

/** The KesherAI processes on this computer (best effort: the server's own process alone when the list cannot be read). */
export async function listProcesses(): Promise<PerfProcess[]> {
  const own: PerfProcess = { name: "kesher-server (this process)", rssMb: Math.round(process.memoryUsage().rss / 1048576) };
  const run = (cmd: string, args: string[]): Promise<string> =>
    new Promise((res) => execFile(cmd, args, { timeout: 8000, windowsHide: true, maxBuffer: 4 << 20 }, (e, out) => res(e ? "" : String(out))));
  const text = process.platform === "win32" ? await run("tasklist", ["/FO", "CSV", "/NH"]) : await run("ps", ["-A", "-o", "comm=,rss="]);
  const lines = text.split(/\r?\n/).map((l) => (process.platform === "win32" ? l.replace(/^("[^"]*"),"[^"]*","[^"]*","[^"]*",/, "$1,") : l.trim().replace(/\s+(\d+)$/, ",$1")));
  const others = pickProcesses(lines);
  // Inside the desktop app the server is the main process, already in the list: do not count it twice.
  return others.some((p) => /kesher/i.test(p.name)) && process.versions.electron ? others : [own, ...others];
}

/**
 * Times one short streamed answer from an OpenAI-compatible server.
 *
 * @param baseUrl - The server's address.
 * @param apiKey - Its key.
 * @param f - fetch (injectable for tests).
 * @returns Time to the first token (ms) and tokens per second, or undefined when the request failed.
 */
export async function measureModel(baseUrl: string, apiKey: string, f: typeof fetch = fetch): Promise<{ ttftMs: number; tokensPerSec: number } | undefined> {
  const t0 = performance.now();
  try {
    const res = await f(`${baseUrl.replace(/\/$/, "")}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: "local", stream: true, max_tokens: 64, temperature: 0, messages: [{ role: "user", content: "Count from 1 to 40, separated by spaces." }] }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok || !res.body) return undefined;
    let first = 0;
    let chunks = 0;
    let rest = "";
    const dec = new TextDecoder();
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      rest += dec.decode(part, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop() ?? "";
      for (const l of lines) {
        if (!l.startsWith("data:") || l.includes("[DONE]")) continue;
        try {
          const d = JSON.parse(l.slice(5)) as { choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }> };
          const t = d.choices?.[0]?.delta;
          if (!t?.content && !t?.reasoning_content) continue;
          if (!first) first = performance.now();
          chunks += 1;
        } catch {
          /* a half line: skip */
        }
      }
    }
    if (!first) return undefined;
    const end = performance.now();
    const secs = Math.max((end - first) / 1000, 0.001);
    return { ttftMs: Math.round(first - t0), tokensPerSec: Math.round((chunks / secs) * 10) / 10 };
  } catch {
    return undefined;
  }
}

/** What a run needs from the server (all optional: the bench command has no engine). */
export interface PerfDeps {
  version: string;
  windowMs?: number;
  /** The local model, when one runs: its address and key. */
  model?: { baseUrl: string; apiKey: string };
  /** Unload then load again and say how long each took (ms). Only when asked: it stops the model for a while. */
  reload?: () => Promise<{ unloadMs: number; loadMs: number }>;
}

/** Runs the measurement. */
export async function runPerf(d: PerfDeps): Promise<PerfRun> {
  const [loop, processes] = await Promise.all([measureLoop(d.windowMs), listProcesses()]);
  const model: NonNullable<PerfRun["model"]> = {};
  if (d.model) Object.assign(model, await measureModel(d.model.baseUrl, d.model.apiKey));
  if (d.reload) Object.assign(model, await d.reload().catch(() => ({})));
  const startup = startupMs();
  return {
    version: d.version,
    at: Date.now(),
    processes,
    totalRssMb: processes.reduce((n, p) => n + p.rssMb, 0),
    loop,
    ...(startup !== undefined ? { startupMs: startup } : {}),
    busy: { windows: loopLagSnapshot().overCount, uptimeS: Math.round(process.uptime()) },
    ...(Object.keys(model).length ? { model } : {}),
  };
}

/** One row of the comparison. */
export interface PerfRow {
  key: string;
  label: { en: string; he: string };
  unit: string;
  baseline?: number;
  current?: number;
  /** Change in percent (current vs baseline), when both exist. */
  deltaPct?: number;
  /** True when lower is better (so a negative change is an improvement). */
  lowerIsBetter: boolean;
}

/**
 * The rows of the before-vs-after view.
 *
 * @param baseline - The saved baseline.
 * @param current - The latest run.
 */
export function comparePerf(baseline?: PerfRun, current?: PerfRun): PerfRow[] {
  const row = (key: string, en: string, he: string, unit: string, lowerIsBetter: boolean, pick: (r: PerfRun) => number | undefined): PerfRow => {
    const b = baseline ? pick(baseline) : undefined;
    const c = current ? pick(current) : undefined;
    return { key, label: { en, he }, unit, lowerIsBetter, ...(b !== undefined ? { baseline: b } : {}), ...(c !== undefined ? { current: c } : {}), ...(b !== undefined && c !== undefined && b !== 0 ? { deltaPct: Math.round(((c - b) / b) * 1000) / 10 } : {}) };
  };
  return [
    row("ram", "Memory, all processes", "זיכרון, כל התהליכים", "MB", true, (r) => r.totalRssMb),
    row("p50", "Event-loop lag p50", "השהיית event loop p50", "ms", true, (r) => r.loop.p50),
    row("p95", "Event-loop lag p95", "השהיית event loop p95", "ms", true, (r) => r.loop.p95),
    row("ttft", "Time to first token", "זמן לטוקן ראשון", "ms", true, (r) => r.model?.ttftMs),
    row("tps", "Tokens per second", "טוקנים לשנייה", "tok/s", false, (r) => r.model?.tokensPerSec),
    row("load", "Model load", "טעינת מודל", "ms", true, (r) => r.model?.loadMs),
    row("unload", "Model unload", "פריקת מודל", "ms", true, (r) => r.model?.unloadMs),
    row("startup", "Startup", "זמן עלייה", "ms", true, (r) => r.startupMs),
    row("busy", "Busy windows", "פעמים שהייתה עסוקה", "×", true, (r) => r.busy.windows),
  ];
}
