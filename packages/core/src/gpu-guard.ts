import { execFile } from "node:child_process";
import { cpus, freemem, setPriority, constants, totalmem } from "node:os";
import { readdir, readFile } from "node:fs/promises";
import { heavyGate } from "./heavy-gate.js";
import { localRuns } from "./local-runs.js";
import { ttlCached } from "./ttl-cache.js";
import { cpuTempLimits, type CpuTempLimits } from "./cpu-temp-limits.js";
import { GameBlockedError } from "./game-signal.js";
import { idleMinutesNow } from "@kesher/shared";

/**
 * Keeps the graphics card safe and the computer pleasant to use while local
 * models run ("don't wreck the graphics card").
 *
 * - **Watches** every NVIDIA card (temperature, load, memory, power) with
 *   `nvidia-smi`: often while something runs, rarely when idle.
 * - **Cools down:** when a card reaches the user's limit, new work waits
 *   (what already runs finishes) until it is back under the resume
 *   temperature.
 * - **Pause / resume:** the user can hold all new local work, and let it go.
 * - **Frees memory:** a model nobody used for a while is unloaded; it loads
 *   again by itself on the next request.
 * - **Gentle mode:** the model engines run at low priority, so the rest of
 *   the computer (games, editing, calls) comes first.
 *
 * Work is held at one place: every local provider's chat, image and video
 * calls go through {@link GpuGuard.before} (see `ProviderRegistry.setGate`).
 */

/** One card's reading. */
export interface GpuReading {
  index: number;
  name: string;
  /** °C. */
  temp: number;
  /** Percent. */
  util: number;
  /** Bytes. */
  memUsed: number;
  memTotal: number;
  /** Watts; undefined when the card does not report it. */
  power?: number;
  powerLimit?: number;
}

/** The guard's settings (config `guard`). */
export interface GuardConfig {
  enabled: boolean;
  /** New work waits at this temperature (°C). */
  maxTemp: number;
  /** …and goes on once every card is back under this. */
  resumeTemp: number;
  /**
   * Load on demand (Roee, 2026-11-21): the chat model is unloaded after this many idle minutes; 0 = keep it loaded.
   * Also the time for any engine without its own setting.
   */
  unloadAfterMinutes: number;
  /** Search by meaning's embedding engine: stopped after this many idle minutes; 0 = keep it loaded. */
  idleEmbeddings?: number;
  /** ComfyUI (pictures, video, music flows): its models freed and the program stopped after this many idle minutes; 0 = keep it. */
  idleComfy?: number;
  /** The small translation model beside the main one: unloaded after this many idle minutes; 0 = keep it loaded. */
  idleTranslator?: number;
  /** Run the engines at low priority. */
  gentle: boolean;
  /**
   * Free the graphics card while a game plays in Unity or Unreal (Play): the loaded models unload when it starts and
   * load again when it ends (play-standby.ts). Undefined counts as on.
   */
  freeForPlay?: boolean;
  /**
   * The unload hours (a weekly schedule, schedule.ts): inside them an idle engine is unloaded after
   * `UNLOAD_HOURS_IDLE_MINUTES`, even one set to stay loaded. Missing or off: only the idle times above apply. It never
   * loads anything.
   */
  unloadHours?: unknown;
  /** New local work waits while the computer's memory (RAM) use is at or above this percent; 0 = no limit. Idle models are unloaded to free it. */
  maxRamPercent: number;
  /** New local work waits while the processor is this busy (percent, averaged over a few readings); 0 = no limit. */
  maxCpuPercent: number;
  /**
   * New local work waits while the processor is this hot (°C); 0 = no limit. Needs a temperature reader (Settings ›
   * Computer: "Install processor temperature reader"); without one this limit does nothing.
   */
  maxCpuTemp: number;
  /** …and goes on once it is back under this (°C). Undefined: 7 °C under {@link maxCpuTemp}. */
  resumeCpuTemp?: number;
  /**
   * `true`: the temperature limits come from the processor's spec ({@link cpuTempLimits}) and {@link maxCpuTemp} /
   * {@link resumeCpuTemp} are ignored. Anything else (undefined too) uses the numbers; the % limit is separate.
   */
  cpuTempAuto?: boolean;
  /** Set by {@link withAutoCpuTemp}: where the processor slows down (°C). Undefined: 5 °C under {@link maxCpuTemp}. */
  slowCpuTemp?: number;
}

/**
 * The config with the temperature limits filled in from the processor's spec when `cpuTempAuto` is on.
 *
 * @param cfg - The saved config.
 * @param limits - {@link cpuTempLimits} of this computer's processor.
 */
export function withAutoCpuTemp(cfg: GuardConfig, limits: CpuTempLimits): GuardConfig {
  return cfg.cpuTempAuto === true ? { ...cfg, maxCpuTemp: limits.stopAt, resumeCpuTemp: limits.resumeAt, slowCpuTemp: limits.slowAt } : cfg;
}

/** The computer's own readings (memory, processor, processor temperature). */
export interface SystemReading {
  ramUsed: number;
  ramTotal: number;
  /** Percent, averaged over the last readings. */
  cpu: number;
  /** °C, when the system tells it (Windows thermal zones, Linux /sys); undefined otherwise. */
  cpuTemp?: number;
}

/** Windows' thermal zone reading (a PowerShell start), kept 2 minutes: a temperature does not need a new program every few seconds. */
const winThermalZone = ttlCached(
  () =>
    new Promise<string>((resolve) =>
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction SilentlyContinue | Measure-Object -Property HighPrecisionTemperature -Maximum).Maximum"],
        { timeout: 8000, windowsHide: true },
        (err, o) => resolve(err ? "" : o),
      ),
    ),
  120_000,
);

/** Reads the processor's temperature; replaceable in tests. */
export type CpuTempReader = (() => Promise<number | undefined>) & {
  /** True while a reading costs next to nothing (a plain local HTTP request), so the guard may ask at its own rate. */
  readonly cheap?: boolean;
};

/**
 * The processor's temperature without administrator rights: Windows' thermal
 * zone counters (tenths of Kelvin), Linux's /sys thermal zones. Many desktops
 * do not report it; then it is undefined and the limit is not used.
 */
export const realCpuTemp: CpuTempReader = async () => {
  if (process.platform === "win32") {
    const out = await winThermalZone();
    const tenthsK = Number(out.trim());
    if (!Number.isFinite(tenthsK) || tenthsK <= 0) return undefined;
    const c = tenthsK / 10 - 273.15;
    return c > 5 && c < 130 ? Math.round(c) : undefined;
  }
  if (process.platform === "linux") {
    // The processor's own sensor first (no install needed: the kernel ships the drivers): AMD k10temp / zenpower
    // (Tctl/Tdie), Intel coretemp (Package id 0). Desktops often have no thermal zone for the processor at all.
    const hw = await linuxHwmonCpuTemp();
    if (hw !== undefined) return hw;
    let best: number | undefined;
    for (let i = 0; i < 12; i++) {
      const v = Number((await readFile(`/sys/class/thermal/thermal_zone${i}/temp`, "utf8").catch(() => "")).trim());
      if (Number.isFinite(v) && v > 0) best = Math.max(best ?? 0, Math.round(v / 1000));
    }
    return best;
  }
  return undefined;
};

/** The hwmon drivers that report the processor itself, best first. */
const CPU_HWMON = ["k10temp", "zenpower", "coretemp", "cpu_thermal"];

/**
 * The processor temperature from Linux hwmon (/sys/class/hwmon/hwmonN): the package or Tctl/Tdie sensor of a known
 * processor driver, in °C, or undefined when there is none.
 *
 * @param root - The hwmon folder (tests pass a fake tree).
 */
export async function linuxHwmonCpuTemp(root = "/sys/class/hwmon"): Promise<number | undefined> {
  const dirs = await readdir(root).catch(() => [] as string[]);
  const found: Array<{ rank: number; dir: string }> = [];
  for (const d of dirs) {
    const name = (await readFile(`${root}/${d}/name`, "utf8").catch(() => "")).trim();
    const rank = CPU_HWMON.indexOf(name);
    if (rank >= 0) found.push({ rank, dir: `${root}/${d}` });
  }
  found.sort((a, b) => a.rank - b.rank);
  for (const { dir } of found) {
    let pick: number | undefined;
    for (let i = 1; i <= 16; i++) {
      const raw = (await readFile(`${dir}/temp${i}_input`, "utf8").catch(() => "")).trim();
      if (!raw) continue;
      const label = (await readFile(`${dir}/temp${i}_label`, "utf8").catch(() => "")).trim();
      const c = Math.round(Number(raw) / 1000);
      if (!Number.isFinite(c) || c <= 5 || c >= 130) continue;
      if (/^(Tctl|Tdie|Package id 0)$/i.test(label)) return c;
      pick ??= c;
    }
    if (pick !== undefined) return pick;
  }
  return undefined;
}

/**
 * Why new work should wait because of the computer itself (not the graphics card), or nothing.
 * Hysteresis: once holding, memory goes on 5 points lower, the processor 15 points lower, its temperature 7 °C lower.
 *
 * @param r - The readings.
 * @param cfg - The limits.
 * @param was - The previous reason.
 * @returns The reason in words (English and Hebrew), or undefined.
 */
export function systemHoldWords(r: SystemReading, cfg: Pick<GuardConfig, "maxRamPercent" | "maxCpuPercent" | "maxCpuTemp" | "resumeCpuTemp">, was?: string): { en: string; he: string } | undefined {
  const ram = r.ramTotal ? (r.ramUsed / r.ramTotal) * 100 : 0;
  const slack = (n: number) => (was ? n : 0);
  // The temperature goes on at its own resume value (default 7 °C under the limit), never at or above the limit.
  const tempSlack = cfg.resumeCpuTemp && cfg.resumeCpuTemp < cfg.maxCpuTemp ? cfg.maxCpuTemp - cfg.resumeCpuTemp : 7;
  if (cfg.maxRamPercent > 0 && ram >= cfg.maxRamPercent - slack(5)) return { en: `memory (RAM) is ${Math.round(ram)}% used (limit ${cfg.maxRamPercent}%)`, he: `הזיכרון (RAM) תפוס ב-${Math.round(ram)}% (גבול ${cfg.maxRamPercent}%)` };
  if (cfg.maxCpuPercent > 0 && r.cpu >= cfg.maxCpuPercent - slack(15)) return { en: `the processor is ${Math.round(r.cpu)}% busy (limit ${cfg.maxCpuPercent}%)`, he: `המעבד עסוק ב-${Math.round(r.cpu)}% (גבול ${cfg.maxCpuPercent}%)` };
  if (cfg.maxCpuTemp > 0 && r.cpuTemp !== undefined && r.cpuTemp >= cfg.maxCpuTemp - slack(tempSlack)) return { en: `the processor is ${r.cpuTemp} °C (limit ${cfg.maxCpuTemp} °C)`, he: `המעבד בטמפרטורה ${r.cpuTemp} °C (גבול ${cfg.maxCpuTemp} °C)` };
  return undefined;
}

/** {@link systemHoldWords} in English only. */
export function systemHold(r: SystemReading, cfg: Pick<GuardConfig, "maxRamPercent" | "maxCpuPercent" | "maxCpuTemp" | "resumeCpuTemp">, was?: string): string | undefined {
  return systemHoldWords(r, cfg, was)?.en;
}

/** The defaults: safe for every NVIDIA card (they slow themselves down near 90 °C). */
/** The safe processor limits (Roee, 29.11): 85% busy; 90 °C, back at 80 °C (the temperature rule works only with a reader). */
export const CPU_SAFE = { maxCpuPercent: 85, maxCpuTemp: 90, resumeCpuTemp: 80 } as const;

export const GUARD_DEFAULTS: GuardConfig = { enabled: true, maxTemp: 83, resumeTemp: 75, unloadAfterMinutes: 10, idleEmbeddings: 5, idleComfy: 5, idleTranslator: 5, gentle: false, freeForPlay: true, maxRamPercent: 0, ...CPU_SAFE };

/** How hard the processor limits press: `ok`, `slow` (the CPU models use half the threads), `hold` (new local work waits). */
export type CpuStage = "ok" | "slow" | "hold";

/**
 * The processor's stage from its busy percent and temperature. Slow-down comes before stopping: `slow` starts 10 points
 * under the busy limit and at `slowCpuTemp` (default 5 °C under the temperature limit); `hold` at the limits. Going back down uses the resume
 * margins (busy: 15 points under the limit to leave `hold`, 20 to leave `slow`; temperature: the resume value).
 * A limit of 0 is off; without a temperature reading the temperature rule does nothing.
 *
 * @param r - The readings.
 * @param cfg - The limits.
 * @param was - The previous stage (for the margins).
 */
export function cpuStage(r: SystemReading, cfg: Pick<GuardConfig, "maxCpuPercent" | "maxCpuTemp" | "resumeCpuTemp" | "slowCpuTemp">, was: CpuStage = "ok"): CpuStage {
  const rank = { ok: 0, slow: 1, hold: 2 } as const;
  const order: CpuStage[] = ["ok", "slow", "hold"];
  const by = (value: number | undefined, limit: number, slowAt: number, backHold: number, backSlow: number): CpuStage => {
    if (limit <= 0 || value === undefined) return "ok";
    if (value >= limit || (was === "hold" && value >= backHold)) return "hold";
    if (value >= slowAt || (rank[was] >= 1 && value >= backSlow)) return "slow";
    return "ok";
  };
  const pct = cfg.maxCpuPercent;
  const temp = cfg.maxCpuTemp;
  const resume = cfg.resumeCpuTemp && cfg.resumeCpuTemp < temp ? cfg.resumeCpuTemp : temp - 7;
  const a = by(r.cpu, pct, pct - 10, pct - 15, pct - 20);
  const slowAt = cfg.slowCpuTemp ?? temp - 5;
  const b = by(r.cpuTemp, temp, slowAt, resume, Math.min(resume, slowAt - 5));
  return order[Math.max(rank[a], rank[b])]!;
}

/** What Settings and the status bar show. */
export interface GuardStatus {
  config: GuardConfig;
  /** The processor's temperature limits from its spec; the ones in force while `config.cpuTempAuto` is on. */
  cpuLimits: CpuTempLimits;
  cards: GpuReading[];
  /** The user paused new work. */
  paused: boolean;
  /** A card is too hot; new work waits. */
  cooling: boolean;
  /** The computer's memory, processor and processor temperature. */
  system: SystemReading;
  /** Why new work waits because of the computer itself (memory, processor), if it does. */
  systemHold?: string;
  /** The same reason in Hebrew. */
  systemHoldHe?: string;
  /** The processor's stage: `slow` (the CPU models use half their threads) before `hold`. */
  cpuStage: CpuStage;
  /** Requests waiting right now. */
  waiting: number;
  /** Requests running right now. */
  running: number;
  /** When the last local request ended (ISO), for "unloads in …". */
  lastActive?: string;
  /** What was unloaded last, and when. */
  lastUnload?: { what: string; at: string };
  /** Free-for-Play state (play-standby.ts), present while a game plays and the setting is on. */
  standby?: StandbyStatus;
}

/** Where the "free the graphics card while the game plays" feature stands (shown in Models, the model chip and the chat). */
export interface StandbyStatus {
  /** `waiting`: a turn is still running, the models unload right after it; `paused`: they are unloaded, new local work waits. */
  state: "waiting" | "paused";
  /** Which editors are in Play. */
  editors: Array<"unreal" | "unity">;
  /** The engines freed for it ("chat model", "ComfyUI"…); empty while waiting. */
  freed: string[];
}

const num = (s: string | undefined) => {
  const n = Number((s ?? "").trim());
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Parses `nvidia-smi --query-gpu=index,name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw,power.limit --format=csv,noheader,nounits`.
 *
 * @param out - Its output.
 * @returns One reading per card (cards that report "[N/A]" for power get none).
 */
export function parseSmi(out: string): GpuReading[] {
  const cards: GpuReading[] = [];
  for (const line of out.split(/\r?\n/)) {
    const f = line.split(",").map((x) => x.trim());
    if (f.length < 6) continue;
    const index = num(f[0]);
    const temp = num(f[2]);
    if (index === undefined || temp === undefined) continue;
    const power = num(f[6]);
    const powerLimit = num(f[7]);
    cards.push({
      index,
      name: f[1]!,
      temp,
      util: num(f[3]) ?? 0,
      memUsed: (num(f[4]) ?? 0) * 1024 ** 2,
      memTotal: (num(f[5]) ?? 0) * 1024 ** 2,
      ...(power !== undefined ? { power } : {}),
      ...(powerLimit !== undefined ? { powerLimit } : {}),
    });
  }
  return cards;
}

/**
 * Whether new work should wait for the cards to cool, with hysteresis: it
 * starts waiting at `maxTemp` and goes on only under `resumeTemp`.
 *
 * @param cards - Current readings.
 * @param cfg - Limits.
 * @param wasCooling - The previous answer.
 * @returns The new answer.
 */
export function shouldCool(cards: readonly GpuReading[], cfg: Pick<GuardConfig, "maxTemp" | "resumeTemp">, wasCooling: boolean): boolean {
  if (!cards.length) return false;
  const hottest = Math.max(...cards.map((c) => c.temp));
  return wasCooling ? hottest >= cfg.resumeTemp : hottest >= cfg.maxTemp;
}

/** Something the guard can unload when idle, and load again on demand. */
export interface Unloadable {
  /** Shown to the user, e.g. "chat model". */
  name: string;
  /** Provider ids that need it (their calls load it again). */
  providers: string[];
  loaded(): boolean;
  unload(): Promise<void>;
  /** Loads it again before a request; undefined when it cannot come back by itself. */
  reload?(): Promise<void>;
  /** Called when one of its providers starts work (for engines that track use themselves). */
  used?(): void;
  /**
   * Its own idle time in minutes (0 = keep it loaded); undefined uses `unloadAfterMinutes`. Read at every check, so a
   * change in Settings applies at once.
   */
  idleMinutes?(): number;
  /** Its own idle minutes hold also inside the unload hours (not cut to one minute there): a game's model between turns. */
  ownIdleAtNight?: boolean;
  /** True while it works on something the guard does not see (an index build, a job in ComfyUI's own editor): never unloaded then. */
  busy?(): boolean;
  /** When it was last used by itself (ms), for engines whose calls do not pass the guard (embeddings). */
  lastUsed?(): number;
  /** Process ids to lower in gentle mode. */
  pids(): number[];
}

/** Reads the cards; replaceable in tests. */
export type SmiReader = () => Promise<string>;

/** Reads the cards with nvidia-smi (the guard's own reader; also used by the model test's video-memory check). */
export const realSmi: SmiReader = () =>
  new Promise((resolve, reject) =>
    execFile(
      "nvidia-smi",
      ["--query-gpu=index,name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw,power.limit", "--format=csv,noheader,nounits"],
      { timeout: 5000, windowsHide: true },
      (err, out) => (err ? reject(err) : resolve(out)),
    ),
  );

/** The guard. One per server. */
export class GpuGuard {
  private cards: GpuReading[] = [];
  private paused = false;
  /** New local work waits because a game plays (play-standby.ts). */
  private playHold = false;
  /** New local work waits because the full game mode is on (heavy-app.ts). */
  private gameHold = false;
  /** The programs behind {@link gameHold}, for the refusal's message. */
  private gameApps: string[] = [];
  /**
   * Providers that go on while a game runs (the small chat model on the processor, which the full game mode keeps
   * for chat); every other local provider is refused then. Set by the server.
   */
  gameExempt?: (providerId: string) => boolean;
  /** Set by PlayStandby: its state for {@link status}. */
  playStatus?: () => StandbyStatus | undefined;
  /** Called when the last local work ends, so PlayStandby can unload right after a running turn. */
  onIdle?: () => void;
  private cooling = false;
  private sys: SystemReading = { ramUsed: 0, ramTotal: totalmem(), cpu: 0 };
  private sysHold?: string;
  private sysHoldHe?: string;
  private stage: CpuStage = "ok";
  /** Told the processor stage at every check (the CPU models slow down, then pause; server wiring). */
  onCpuStage?: (stage: CpuStage) => void;
  private cpuSamples: number[] = [];
  private lastCpu?: { idle: number; total: number };
  private lastTempAt = 0;
  private waiting = 0;
  private running = 0;
  private lastActive = Date.now();
  private lastUnload?: GuardStatus["lastUnload"];
  private timer?: NodeJS.Timeout;
  private smiWorks = true;
  private readonly wakers = new Set<() => void>();
  private readonly items: Unloadable[] = [];
  /** When each engine was last used through the guard (ms). */
  private readonly usedAt = new Map<Unloadable, number>();

  /**
   * @param config - The `guard` config section (read live, so changes apply at once).
   * @param smi - Reads the cards (tests pass a fake).
   * @param notify - Tells the user something happened (cooling started, model unloaded).
   */
  constructor(
    private readonly config: () => GuardConfig,
    private readonly smi: SmiReader = realSmi,
    private readonly notify: (text: string) => void = () => undefined,
    private readonly cpuTemp: CpuTempReader = realCpuTemp,
    private readonly memory: () => { used: number; total: number } = () => ({ used: totalmem() - freemem(), total: totalmem() }),
    cpuName: string = cpus()[0]?.model ?? "",
  ) {
    this.limits = cpuTempLimits(cpuName);
  }

  /** This computer's processor temperature limits from its spec (used while `guard.cpuTempAuto` is on). */
  readonly limits: CpuTempLimits;

  /** Memory and processor now (the processor averaged over the last 4 readings). */
  private async readSystem(cfg: GuardConfig): Promise<void> {
    const mem = this.memory();
    let idle = 0;
    let total = 0;
    for (const c of cpus()) {
      idle += c.times.idle;
      total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
    }
    if (this.lastCpu && total > this.lastCpu.total) {
      const busy = 100 - ((idle - this.lastCpu.idle) / (total - this.lastCpu.total)) * 100;
      this.cpuSamples = [...this.cpuSamples.slice(-3), Math.max(0, Math.min(100, busy))];
    }
    this.lastCpu = { idle, total };
    const cpu = this.cpuSamples.length ? this.cpuSamples.reduce((a, b) => a + b, 0) / this.cpuSamples.length : 0;
    // The old reader costs a process start on Windows: read it only when its limit is on, at most every minute. The
    // installed reader (cpu-temp.ts) is a local HTTP request: asked at every check.
    let cpuTemp = this.sys.cpuTemp;
    if (cfg.maxCpuTemp > 0 && (this.cpuTemp.cheap || Date.now() - this.lastTempAt > 60_000)) {
      this.lastTempAt = Date.now();
      cpuTemp = await this.cpuTemp().catch(() => undefined);
    }
    this.sys = { ramUsed: mem.used, ramTotal: mem.total, cpu: Math.round(cpu), ...(cpuTemp !== undefined ? { cpuTemp } : {}) };
  }

  /**
   * Adds an engine the guard may unload when idle.
   *
   * @param item - The engine.
   */
  add(item: Unloadable): void {
    this.items.push(item);
    // Counted from now: an engine loaded before it was added is not unloaded at the first check.
    this.usedAt.set(item, Date.now());
  }

  /** Marks the engines that serve a provider (all of them when none is named) as used now. */
  private markUsed(providerId?: string): void {
    for (const item of this.items) if (!providerId || item.providers.includes(providerId)) this.usedAt.set(item, Date.now());
  }

  /**
   * The engines due to be unloaded now: loaded, not busy, not kept loaded, and idle longer than their own time.
   * Nothing is due while any local work runs or waits (never in the middle of a generation or a job).
   *
   * @param now - The time (ms).
   */
  idleDue(now = Date.now()): Unloadable[] {
    if (this.running > 0 || this.waiting > 0) return [];
    const cfg = this.config();
    return this.items.filter((item) => {
      const base = item.idleMinutes?.() ?? cfg.unloadAfterMinutes;
      const minutes = item.ownIdleAtNight ? base : idleMinutesNow(base, cfg.unloadHours, now);
      if (!(minutes > 0) || !item.loaded() || item.busy?.()) return false;
      const last = Math.max(this.usedAt.get(item) ?? 0, item.lastUsed?.() ?? 0);
      return now - last > minutes * 60_000;
    });
  }

  /** Starts watching. */
  start(): void {
    const tick = async () => {
      await this.check().catch(() => undefined);
      const busy = this.running > 0 || this.waiting > 0 || this.cooling || !!this.sysHold;
      this.timer = setTimeout(() => void tick(), busy ? 3000 : 15_000);
      this.timer.unref?.();
    };
    void tick();
  }

  /**
   * Whether another program is working the graphics card hard now (a game, a shader build, a render): a card at 60 %
   * or more while no local work of ours runs. Background routines wait while it is (found on the PC: the "feature
   * research" routine loaded the chat model while a game was being built).
   *
   * @returns True when the card is busy with something else.
   */
  othersBusy(): boolean {
    return this.running === 0 && this.cards.some((c) => c.util >= 60);
  }

  /** Stops watching. */
  stop(): void {
    clearTimeout(this.timer);
  }

  /** One round: read the cards, cool down or go on, unload idle engines, lower priorities. */
  async check(): Promise<void> {
    const cfg = this.config();
    if (this.smiWorks) {
      try {
        this.cards = parseSmi(await this.smi());
      } catch {
        // No NVIDIA card or driver: nothing to watch (pause and unloading still work).
        this.smiWorks = false;
        this.cards = [];
      }
    }
    const was = this.cooling;
    this.cooling = cfg.enabled && shouldCool(this.cards, cfg, was);
    if (this.cooling && !was) {
      const hot = this.cards.reduce((a, b) => (b.temp > a.temp ? b : a));
      this.notify(`${hot.name} reached ${hot.temp} °C — new work waits until it cools to ${cfg.resumeTemp} °C.`);
    }
    if (!this.cooling && was) this.release();

    // The computer itself: memory, processor, processor temperature.
    const sysCfg = withAutoCpuTemp(cfg, this.limits);
    await this.readSystem(sysCfg).catch(() => undefined);
    const hadSys = this.sysHold;
    const why = cfg.enabled ? systemHoldWords(this.sys, sysCfg, hadSys) : undefined;
    this.sysHold = why?.en;
    this.sysHoldHe = why?.he;
    if (this.sysHold && !hadSys) {
      this.notify(`New local work waits: ${this.sysHold}.`);
      // Short of memory: free what nobody is using.
      if (/memory/.test(this.sysHold) && this.running === 0) await this.freeNow();
    }
    if (!this.sysHold && hadSys) this.release();
    this.stage = cfg.enabled ? cpuStage(this.sys, sysCfg, this.stage) : "ok";
    this.onCpuStage?.(this.stage);

    // Load on demand: each engine is unloaded after its own idle time (Settings → load on demand), whether or not the
    // temperature guard is on.
    for (const item of this.idleDue()) {
      // Checked again right before each unload: the unload before it took time, and work may have started meanwhile
      // (scan 171: never unload under a job that began after the list was made).
      if (this.running > 0 || this.waiting > 0) break;
      if (!item.loaded() || item.busy?.()) continue;
      await item.unload().catch(() => undefined);
      this.lastUnload = { what: item.name, at: new Date().toISOString() };
      // Still running after its unload (ComfyUI with its editor open keeps the program, only its models are freed):
      // counted from now, so it is not freed again at every check.
      if (item.loaded()) this.usedAt.set(item, Date.now());
    }

    if (cfg.gentle) {
      for (const pid of this.items.flatMap((i) => i.pids())) {
        try {
          setPriority(pid, constants.priority.PRIORITY_BELOW_NORMAL);
        } catch {
          // the process just ended
        }
      }
    }
  }

  /** The processes of the models KesherAI runs now (the engine, ComfyUI…): never closed as left over. */
  ownPids(): number[] {
    return this.items.flatMap((i) => i.pids());
  }

  /** @returns How many local requests run right now (a turn mid-answer, a picture being made). */
  runningCount(): number {
    return this.running;
  }

  /**
   * Holds (or lets go of) new local work for a game in Play; unlike {@link setPaused} the user did not ask for it,
   * so the pause button and its note stay as they were.
   *
   * @param on - True while the game plays.
   */
  holdForPlay(on: boolean): void {
    this.playHold = on;
    if (!on) this.release();
  }

  /**
   * Stops (or lets go of) all new local work while a game runs with the full game mode (heavy-app.ts): a local model
   * start is refused at once with a short message (game-signal.ts), work already waiting is refused too, cloud
   * providers are not touched. Like {@link holdForPlay}, the pause button and its note stay as they were.
   *
   * @param on - True while the game mode stops local work.
   * @param apps - The programs that hold the card, for the message.
   */
  holdForGame(on: boolean, apps: string[] = []): void {
    this.gameHold = on;
    this.gameApps = on ? apps : [];
    if (!on) this.release();
  }

  /** @returns Whether the full game mode holds local work now (a game runs; heavy-app.ts). */
  get gameMode(): boolean {
    return this.gameHold;
  }

  /**
   * Unloads every loaded engine that is not busy, for Play.
   *
   * @returns The names of the engines that were unloaded.
   */
  async unloadLoaded(): Promise<string[]> {
    const done: string[] = [];
    for (const item of this.items) {
      if (!item.loaded() || item.busy?.()) continue;
      if (await item.unload().then(() => true, () => false)) {
        done.push(item.name);
        this.lastUnload = { what: item.name, at: new Date().toISOString() };
      }
    }
    return done;
  }

  /**
   * Unloads the loaded engines that serve one provider (not the others), e.g. the chat model before a video job.
   *
   * @param providerId - The provider whose engine is freed (`llamacpp` for the chat model).
   * @returns The names of the engines that were unloaded.
   */
  async unloadProvider(providerId: string): Promise<string[]> {
    const done: string[] = [];
    for (const item of this.items) {
      if (!item.providers.includes(providerId) || !item.loaded() || item.busy?.()) continue;
      if (await item.unload().then(() => true, () => false)) {
        done.push(item.name);
        this.lastUnload = { what: item.name, at: new Date().toISOString() };
      }
    }
    return done;
  }

  /**
   * Loads engines unloaded for Play again (the ones that can come back by themselves), without waiting for a request.
   *
   * @param names - What {@link unloadLoaded} returned.
   */
  async reloadNamed(names: string[]): Promise<void> {
    for (const item of this.items) {
      if (!names.includes(item.name) || item.loaded() || !item.reload) continue;
      await item.reload().catch(() => undefined);
    }
  }

  /** @returns Whether an engine is loaded and not busy now (the game mode frees it again; heavy-app.ts). */
  anyLoaded(): boolean {
    return this.items.some((item) => item.loaded() && !item.busy?.());
  }

  /** Whether anything of ours is loaded on a card or working now ({@link anyLoaded} leaves the busy ones out). */
  anyHeld(): boolean {
    return this.items.some((item) => item.loaded() || !!item.busy?.());
  }

  /** Unloads every loaded engine now (while nothing runs), to free the cards' memory. */
  async freeNow(): Promise<void> {
    for (const item of this.items) {
      if (!item.loaded() || item.busy?.()) continue;
      await item.unload().catch(() => undefined);
      this.lastUnload = { what: item.name, at: new Date().toISOString() };
    }
  }

  private release(): void {
    for (const w of [...this.wakers]) w();
  }

  /** Whether a game refuses this provider's work now (see {@link holdForGame}). */
  private gameRefuses(providerId: string): boolean {
    return this.gameHold && !this.gameExempt?.(providerId);
  }

  /** Whether this provider's new work waits now (a game's hold counts only for the providers it refuses). */
  private holdingFor(providerId: string): boolean {
    return this.paused || this.playHold || this.gameRefuses(providerId) || this.cooling || !!this.sysHold;
  }

  /**
   * Holds or lets go of all new local work.
   *
   * @param on - True to pause.
   */
  setPaused(on: boolean): void {
    this.paused = on;
    if (!on) this.release();
  }

  /**
   * Marks activity that does not go through a provider (ComfyUI's own editor).
   *
   * @param providerId - Whose engine was used.
   */
  touch(providerId?: string): void {
    this.lastActive = Date.now();
    if (providerId) this.markUsed(providerId);
    if (providerId) for (const item of this.items) if (item.providers.includes(providerId)) item.used?.();
  }

  /** Called before a model runs (at most every 30 s): closes KesherAI's own engines left running (server.ts). */
  beforeUse?: () => Promise<void>;
  private lastBeforeUse = 0;

  /**
   * Waits until local work may start, and loads an unloaded engine again.
   * Call {@link after} when the work ends.
   *
   * @param providerId - The provider about to run.
   * @param signal - Cancels the wait.
   */
  async before(providerId: string, signal?: AbortSignal): Promise<void> {
    if (this.beforeUse && Date.now() - this.lastBeforeUse > 30_000) {
      this.lastBeforeUse = Date.now();
      await this.beforeUse().catch(() => undefined);
    }
    this.waiting++;
    try {
      while (this.config().enabled && this.holdingFor(providerId)) {
        if (signal?.aborted) throw new Error("Cancelled while waiting for the graphics card.");
        // A game runs: refused with a clear message instead of a silent wait (cloud models are not gated here).
        if (this.gameRefuses(providerId)) throw new GameBlockedError(this.gameApps);
        await new Promise<void>((resolve) => {
          const done = () => {
            this.wakers.delete(done);
            signal?.removeEventListener("abort", done);
            clearTimeout(t);
            resolve();
          };
          const t = setTimeout(done, 5000);
          this.wakers.add(done);
          signal?.addEventListener("abort", done, { once: true });
        });
        // A paused guard with the switch turned off lets everything through.
        if (!this.config().enabled) this.paused = false;
      }
    } finally {
      this.waiting--;
    }
    this.running++;
    this.lastActive = Date.now();
    this.markUsed(providerId);
    try {
      for (const item of this.items) {
        if (!item.providers.includes(providerId)) continue;
        if (!item.loaded() && item.reload) await item.reload();
        item.used?.();
      }
    } catch (err) {
      this.after();
      throw err;
    }
  }

  /**
   * Ends what {@link before} started.
   *
   * @param providerId - The provider that ran; its engines' idle time starts again now (all engines when not named).
   */
  after(providerId?: string): void {
    this.running = Math.max(0, this.running - 1);
    this.lastActive = Date.now();
    this.markUsed(providerId);
    if (this.running === 0) this.onIdle?.();
  }

  /**
   * Picture and video generation is a heavy job: one at a time with the other heavy jobs (builds, installs, big model
   * loads), the rest wait in the queue (see `heavy-gate.ts`).
   *
   * @param method - `generateImage` or `generateVideo`.
   * @param providerId - The provider that runs it.
   * @param job - The call.
   * @param signal - Cancels the wait.
   */
  heavy<T>(method: string, providerId: string, job: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const video = method === "generateVideo";
    // Marked as a local run while it runs (local-runs.ts), not while it waits its turn: the update waits for it.
    return heavyGate.run({ en: `${video ? "making a video" : "making a picture"} (${providerId})`, he: `${video ? "יצירת סרטון" : "יצירת תמונה"} (${providerId})` }, () => localRuns.track(video ? "video" : "image", providerId, job), signal);
  }

  /** @returns What Settings shows. */
  status(): GuardStatus {
    return {
      config: this.config(),
      cpuLimits: this.limits,
      cards: this.cards,
      paused: this.paused,
      cooling: this.cooling,
      system: this.sys,
      ...(this.sysHold ? { systemHold: this.sysHold, systemHoldHe: this.sysHoldHe } : {}),
      cpuStage: this.stage,
      waiting: this.waiting,
      running: this.running,
      lastActive: new Date(this.lastActive).toISOString(),
      ...(this.lastUnload ? { lastUnload: this.lastUnload } : {}),
      ...(this.playStatus?.() ? { standby: this.playStatus() as StandbyStatus } : {}),
    };
  }
}
