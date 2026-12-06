/**
 * KesherAI's own memory, process by process (Health › "KesherAI's memory", GET /api/pc-health/app-memory). The desktop app
 * passes Electron's `app.getAppMetrics()`; without it (the command line, a browser build) the core reports only its own
 * Node process. Pure formatting and sorting, kept here so the route and the page agree and it is tested without Electron.
 */

/** One process as Electron's `app.getAppMetrics()` reports it (only the fields used here). */
export interface RawAppMetric {
  pid: number;
  /** "Browser", "Tab", "GPU", "Utility", ... */
  type: string;
  /** Name of a utility process, when it has one. */
  name?: string;
  serviceName?: string;
  /** `workingSetSize` is in kilobytes. */
  memory?: { workingSetSize?: number };
}

/** One row of the breakdown. */
export interface AppProcessRow {
  pid: number;
  /** Process type, readable ("Main", "Window", "GPU", "Utility", ...). */
  type: string;
  /** A short name: the utility's own name, else the type. */
  name: string;
  /** Working set in megabytes, one decimal. */
  mb: number;
}

/** What the route returns. */
export interface AppMemory {
  /** Biggest first. */
  processes: AppProcessRow[];
  /** The sum, megabytes with one decimal. */
  totalMb: number;
  /** "electron" when the desktop gave the per-process metrics, "node" when only the core process is known. */
  source: "electron" | "node";
}

/** Electron's type names, shown the way a person calls them. */
const TYPE_NAMES: Record<string, string> = { Browser: "Main", Tab: "Window", GPU: "GPU", Utility: "Utility", Zygote: "Zygote", "Sandbox helper": "Sandbox helper" };

const mb1 = (kb: number): number => Math.round((kb / 1024) * 10) / 10;

/**
 * Turns the raw metrics into sorted rows with a total. Entries that are not objects, or have no usable size, are skipped
 * (the input comes from the desktop bridge, so it is checked, not trusted).
 *
 * @param raw - `app.getAppMetrics()` or a list of the same shape.
 * @param source - Where the numbers came from.
 * @returns The rows biggest first (ties by pid) and the total.
 */
export function summarizeAppMemory(raw: readonly unknown[], source: AppMemory["source"] = "electron"): AppMemory {
  const processes: AppProcessRow[] = [];
  for (const x of raw) {
    if (!x || typeof x !== "object") continue;
    const m = x as RawAppMetric;
    const kb = m.memory?.workingSetSize;
    if (typeof m.pid !== "number" || typeof kb !== "number" || !Number.isFinite(kb) || kb < 0) continue;
    const type = typeof m.type === "string" ? m.type : "Other";
    const own = typeof m.name === "string" && m.name.trim() ? m.name : typeof m.serviceName === "string" ? m.serviceName : "";
    processes.push({ pid: m.pid, type: TYPE_NAMES[type] ?? type.slice(0, 40), name: (own || TYPE_NAMES[type] || type).slice(0, 60), mb: mb1(kb) });
  }
  processes.sort((a, b) => b.mb - a.mb || a.pid - b.pid);
  const totalMb = Math.round(processes.reduce((n, p) => n + p.mb, 0) * 10) / 10;
  return { processes, totalMb, source };
}

/**
 * The fallback without Electron: the core's own Node process from `process.memoryUsage()`.
 *
 * @param pid - `process.pid`.
 * @param rssBytes - `process.memoryUsage().rss`.
 */
export function nodeOnlyMemory(pid: number, rssBytes: number): AppMemory {
  return summarizeAppMemory([{ pid, type: "Utility", name: "KesherAI core (Node)", memory: { workingSetSize: Math.round(rssBytes / 1024) } }], "node");
}

/**
 * A size for the page: "812 MB", "1.4 GB".
 *
 * @param mb - Megabytes.
 */
export function formatMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}
