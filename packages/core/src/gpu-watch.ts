/**
 * The light profile's graphics rule, fed cheaply (heavy-app.ts: "more than 500 MB of video memory and more than 30 % 3D").
 * `Get-Counter` takes seconds, so on NVIDIA cards this asks `nvidia-smi` instead (one short spawn, ~100 ms): first
 * `pmon -c 1 -s um` (per-process sm % and frame-buffer MB, graphics "G" rows included), and where that fails the compute
 * list plus the card's total use. Looks at most every 10 s, never blocks the event loop, and a machine without
 * `nvidia-smi` is detected once and never asked again.
 */
import { execFile } from "node:child_process";
import { parseGpuApps } from "./pc-fix.js";
import { parseGpuCounters, programKey, type GpuProcess } from "./heavy-app.js";
import { smiFromSource } from "./smi-source.js";

/** One row of `nvidia-smi pmon`. */
export interface PmonRow {
  pid: number;
  /** "G" (graphics), "C" (compute), "C+G", or "" when not shown. */
  type: string;
  /** Streaming-multiprocessor use, percent (0 when "-"). */
  smPct: number;
  /** Frame-buffer memory, MB (0 when "-"). */
  fbMb: number;
  /** The program's name as nvidia-smi prints it (cut short by the driver). */
  command: string;
}

/** A number from a pmon cell: "-" or anything else unreadable is 0. */
const cell = (v: string | undefined): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * Parses `nvidia-smi pmon -c 1 -s um`. Columns are found by the header line (`# gpu pid type sm mem enc dec ... fb ... command`),
 * since drivers add columns; the command is the rest of the line.
 *
 * @param out - What pmon printed.
 * @returns One row per process (empty when there is none or the output is not pmon's).
 */
export function parsePmon(out: string): PmonRow[] {
  const lines = out.split(/\r?\n/).map((l) => l.trim());
  const head = lines.find((l) => /^#\s*gpu\s+pid\b/i.test(l));
  if (!head) return [];
  const cols = head.replace(/^#\s*/, "").toLowerCase().split(/\s+/);
  const at = (n: string) => cols.indexOf(n);
  const [iPid, iType, iSm, iFb, iCmd] = [at("pid"), at("type"), at("sm"), at("fb"), at("command")];
  if (iPid < 0 || iCmd < 0) return [];
  const rows: PmonRow[] = [];
  for (const l of lines) {
    if (!l || l.startsWith("#")) continue;
    const f = l.split(/\s+/);
    const pid = Number(f[iPid]);
    if (!Number.isInteger(pid) || pid <= 0 || f.length <= iCmd) continue;
    rows.push({ pid, type: iType >= 0 && f[iType] !== "-" ? (f[iType] ?? "") : "", smPct: cell(f[iSm]), fbMb: cell(f[iFb]), command: f.slice(iCmd).join(" ") });
  }
  return rows;
}

/** What the reader needs; tests pass fakes. */
export interface GpuReaderDeps {
  /** Runs `nvidia-smi` with the arguments and resolves its output; rejects when it is missing, fails or times out. */
  smi?: (args: string[]) => Promise<string>;
  /** Process id → name (the game watch's cached list); a name from here beats the driver's cut-short one. */
  names?: () => Map<number, string>;
  /** KesherAI's own engines (llama.cpp, ComfyUI): never counted. */
  ownPids?: () => number[];
  now?: () => number;
  /**
   * Windows' own per-process counters (`GPU Process Memory` dedicated bytes, `GPU Engine` 3D use), asked when nvidia-smi
   * is missing (AMD, Intel) or shows no use for any program (on Windows' WDDM driver pmon often prints "-" for every
   * game: GTA 6 on 12.12 was never seen). Resolves `typeperf` CSV; default: the real typeperf on Windows, none elsewhere.
   */
  counters?: () => Promise<string>;
}

/** The two counter sets the Windows fallback reads. */
const COUNTERS = ["\\GPU Process Memory(*)\\Dedicated Usage", "\\GPU Engine(*engtype_3D)\\Utilization Percentage"];

/** The real Windows counters: two samples one second apart (the 3D use is a rate), 8 s limit, no window. */
export const realCounters = (): Promise<string> =>
  new Promise((ok, no) => execFile("typeperf", [...COUNTERS, "-sc", "2"], { timeout: 8000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (e, out) => (e ? no(e) : ok(String(out)))));

/**
 * Parses `typeperf` CSV of the GPU counters into per-process use (the last sample row; KesherAI's own processes left out).
 *
 * @param out - What typeperf printed (a header row of counter paths, then quoted sample rows).
 * @param names - Process id → name (a name from here beats `pid N`).
 * @param own - KesherAI's own process ids (never counted).
 * @returns One entry per process with a pid in the counters (empty on junk).
 */
export function parseTypeperfGpu(out: string, names: Map<number, string>, own: ReadonlySet<number> = new Set()): GpuProcess[] {
  const rows = out
    .split(/\r?\n/)
    .filter((l) => l.startsWith('"'))
    .map((l) => l.split('","').map((c) => c.replace(/^"|"$/g, "")));
  const head = rows[0];
  const last = rows.length > 1 ? rows[rows.length - 1] : undefined;
  if (!head || !last) return [];
  const mem: string[] = [];
  const util: string[] = [];
  head.forEach((path, i) => {
    if (i === 0) return;
    const pid = Number(/pid_(\d+)/i.exec(path)?.[1]);
    if (!Number.isFinite(pid) || own.has(pid)) return;
    const line = `${path}\t${last[i] ?? ""}`;
    if (/dedicated usage/i.test(path)) mem.push(line);
    else if (/utilization percentage/i.test(path)) util.push(line);
  });
  return parseGpuCounters(mem, util, names).filter((g) => g.vramMb > 0 || g.gpuPct > 0);
}

/** Whether a list shows any program using the card (a pmon of dashes shows none). */
const anyUse = (list: readonly GpuProcess[]): boolean => list.some((g) => g.vramMb > 0 || g.gpuPct > 0);

/** Minimum time between two looks. */
export const GPU_LOOK_MS = 10_000;
/** Time between two looks while nothing of ours is on the card and the last look showed nothing heavy. */
export const GPU_IDLE_LOOK_MS = 60_000;

/** The real spawn: async, 2 s limit, no window. */
const realSmi = async (args: string[]): Promise<string> =>
  (await smiFromSource(args)) ?? new Promise<string>((ok, no) => execFile("nvidia-smi", args, { timeout: 2000, windowsHide: true, maxBuffer: 1024 * 1024 }, (e, out) => (e ? no(e) : ok(String(out)))));

/** Reads the per-process graphics use of an NVIDIA card (see the file's comment). One per server. */
export class GpuReader {
  private last = { at: -Infinity, list: [] as GpuProcess[] };
  /** Not NVIDIA (or no nvidia-smi): set once, then every read is empty with no spawn. */
  private absent = false;
  /** Whether `pmon` worked the last time (false: use the compute list). */
  private pmon = true;
  private busy?: Promise<GpuProcess[]>;

  /** @param d - In tests: fakes for the spawn, the names, the own pids and the clock. */
  constructor(private readonly d: GpuReaderDeps = {}) {}

  /**
   * The processes using the card, at most every 10 s (a look in between returns the last one).
   *
   * @param idle - Set when nothing of ours is on the card or running: the last look then serves for up to a minute,
   *   unless `idle.calm` says it showed something worth watching (so one short spike is never counted as lasting).
   * @returns The processes (empty when none, when the machine has no NVIDIA card, or on a failure).
   */
  read(idle?: { calm: (list: GpuProcess[]) => boolean }): Promise<GpuProcess[]> {
    const now = (this.d.now ?? Date.now)();
    if (this.absent && !this.counterReader()) return Promise.resolve([]);
    if (this.busy) return this.busy;
    const gap = idle && idle.calm(this.last.list) ? GPU_IDLE_LOOK_MS : GPU_LOOK_MS;
    if (now - this.last.at < gap) return Promise.resolve(this.last.list);
    this.busy = this.look()
      .catch(() => [] as GpuProcess[])
      .then((list) => ((this.last = { at: now, list }), list))
      .finally(() => (this.busy = undefined));
    return this.busy;
  }

  /** One look: nvidia-smi first; when it is missing or shows no use, Windows' own counters. */
  private async look(): Promise<GpuProcess[]> {
    const own = new Set(this.d.ownPids?.() ?? []);
    const names = this.d.names?.() ?? new Map<number, string>();
    const list = await this.lookSmi(own, names);
    const counters = this.counterReader();
    if (anyUse(list) || !counters) return list;
    const viaCounters = parseTypeperfGpu(await counters().catch(() => ""), names, own);
    return viaCounters.length ? viaCounters : list;
  }

  /** The Windows counters: the injected one, else the real typeperf on Windows (not when a test fakes nvidia-smi). */
  private counterReader(): (() => Promise<string>) | undefined {
    return this.d.counters ?? (process.platform === "win32" && !this.d.smi ? realCounters : undefined);
  }

  /** nvidia-smi: pmon first, else the compute list with the card's total use on the biggest holder. */
  private async lookSmi(own: Set<number>, names: Map<number, string>): Promise<GpuProcess[]> {
    if (this.absent) return [];
    const smi = this.d.smi ?? realSmi;
    const nameOf = (pid: number, fallback: string) => names.get(pid) ?? programKey(fallback);
    try {
      if (this.pmon) {
        const rows = parsePmon(await smi(["pmon", "-c", "1", "-s", "um"]));
        return rows.filter((r) => !own.has(r.pid)).map((r) => ({ name: nameOf(r.pid, r.command), vramMb: r.fbMb, gpuPct: r.smPct }));
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        this.absent = true;
        return [];
      }
      this.pmon = false; // an old driver or a card pmon does not cover: the compute list instead
    }
    let apps: ReturnType<typeof parseGpuApps>;
    let total: number;
    try {
      apps = parseGpuApps(await smi(["--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader,nounits"]));
      total = cell((await smi(["--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"])).split(/\r?\n/)[0]?.trim());
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") this.absent = true;
      return [];
    }
    const list = apps.filter((a) => !own.has(a.pid)).map((a) => ({ pid: a.pid, name: nameOf(a.pid, a.name), vramMb: a.bytes / 1024 ** 2 }));
    // The card's total use cannot be split by process: it goes to the one holding most memory (a game, not a helper).
    const top = list.reduce<(typeof list)[number] | undefined>((b, x) => (!b || x.vramMb > b.vramMb ? x : b), undefined);
    return list.map((x) => ({ name: x.name, vramMb: x.vramMb, gpuPct: x === top ? total : 0 }));
  }
}
