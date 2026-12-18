/**
 * The pool of small models on the processor (cpu-pool.ts) made from the real llama.cpp. Two engines, the same
 * behaviour:
 * - router mode (llama.cpp b7400 and newer): one `llama-server --models-preset <ini> --no-models-autoload` that starts
 *   each role's model as its own child process on `POST /models/load` and stops it on `/models/unload`; requests pick
 *   the model by the role's name in their `model` field;
 * - one llama-server per role (older builds, or when the router does not start).
 * Every model runs with `-ngl 0`, `--prio -1` and below-normal process priority (children inherit it), optionally
 * pinned to the X3D chip's CCD without the extra cache (`--cpu-range`).
 */
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { constants as osConstants, cpus, platform, setPriority, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { KesherConfig } from "../config.js";
import { CpuPool, CPU_ROLES, idleWithFloor, WATCHDOG_MIN_IDLE, type CpuRole, type PoolEngine, type PoolSettings, type RoleSpec } from "../cpu-pool.js";
import { pinRange } from "../cpu-safety.js";
import { readChatStream } from "../cpu-stream.js";
import type { GameWatch } from "../game-watch.js";
import { LlamaEngine, freePort } from "../llamacpp.js";
import { classifyProcs, listLlamaServers, ownProgram, pidAlive, reapOrphans, stopProcessTree, type ProcView } from "../llama-procs.js";

/** The first llama.cpp build taken to have router mode (`--models-preset`); an older one gets one server per role. */
export const ROUTER_BUILD = 7400;
/** The model id prefix the translator uses for its CPU model (never a registry provider: calls go through the pool). */
export const CPU_PROVIDER = "llamacpp-cpu";

/** How long the card's process list is reused (each reading starts PowerShell on Windows; the cards poll every 5 s). */
export const PROCS_CACHE_MS = 15_000;

/** Context per role (tokens): short checks and translations; embeddings read whole passages in one batch. */
const CTX: Record<CpuRole, number> = { gate: 8192, chat: 8192, watchdog: 4096, translator: 4096, embeddings: 8192 };

/** A chat message for {@link CpuModels.complete}. */
export interface CpuMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Where a role's requests go. */
interface Target {
  baseUrl: string;
  apiKey: string;
  model: string;
}

/** An engine that can also say where a loaded role answers. */
interface Backend extends PoolEngine {
  readonly kind: "router" | "instances";
  target(role: CpuRole): Target | undefined;
  stopAll(): Promise<void>;
  /** Its own processes: pid → role (`router` for the router; its children are found by their parent). */
  pids(): Map<number, string>;
}

/**
 * The llama.cpp arguments of a role's model, as `[flag, value]` pairs (the router's preset uses the same names).
 *
 * One slot and no host-RAM prompt cache (Roee, 7.12: the chat role's 1.8 GB model held 7.3 GB). The router's children
 * do not get LlamaEngine's own defaults, so llama.cpp's took over: four slots (`-np` auto) and an 8 GB prompt cache
 * (`--cache-ram 8192`) that fills with every chat's prompts and is never given back while the model stays loaded.
 *
 * @param role - The role (its context size).
 * @param spec - Its model.
 * @param threads - Threads it loads with.
 * @param cpuRange - The X3D plain-CCD range, when pinned.
 */
export function roleArgs(role: CpuRole, spec: RoleSpec, threads: number, cpuRange?: string): Array<[string, string]> {
  const out: Array<[string, string]> = [["n-gpu-layers", "0"], ["threads", String(threads)], ["ctx-size", String(CTX[role])], ["parallel", "1"], ["cache-ram", "0"], ["prio", "-1"]];
  if (spec.embeddings) out.push(["embeddings", "true"], ["ubatch-size", "8192"], ["batch-size", "8192"]);
  if (cpuRange) out.push(["cpu-range", cpuRange]);
  return out;
}

/**
 * The router's preset file: one section per role, named after the role.
 *
 * @param entries - Each role's model, threads and CPU range.
 * @returns The INI text.
 */
export function presetIni(entries: Array<{ role: CpuRole; spec: RoleSpec; threads: number; cpuRange?: string }>): string {
  const lines = ["; Written by KesherAI (CPU models pool); rewritten when a model or its threads change.", ""];
  for (const e of entries) {
    lines.push(`[${e.role}]`, `model = ${e.spec.file}`);
    for (const [k, v] of roleArgs(e.role, e.spec, e.threads, e.cpuRange)) lines.push(`${k} = ${v}`);
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * One log line on whether the router really read its preset: each role should be listed by `GET /models` with its
 * status (`status.value`, e.g. `unloaded` right after a start), and when the router shows a model's arguments
 * (`status.args`), they should carry the preset's file name, threads and context. Model keys and statuses only —
 * never a path — so the PC check "the router really started" can be read straight from the log.
 *
 * @param list - The router's `GET /models` answer.
 * @param entries - The roles written into the preset.
 * @returns The line, e.g. "CPU pool: router started with 2/2 preset models (gate ok [unloaded]; chat ok [unloaded])."
 */
export function presetCheckLine(list: unknown, entries: Array<{ role: CpuRole; spec: RoleSpec; threads: number }>): string {
  const data = Array.isArray((list as { data?: unknown } | undefined)?.data) ? ((list as { data: unknown[] }).data as Array<{ id?: unknown; status?: { args?: unknown; value?: unknown; failed?: unknown } }>) : [];
  let listed = 0;
  const parts = entries.map((e) => {
    const m = data.find((x) => x.id === e.role);
    if (!m) return `${e.role} missing`;
    listed++;
    // The router's own state word for this key, plus its failure flag when it says so.
    const at = ` [${m.status?.value === undefined ? "no status" : String(m.status.value)}${m.status?.failed ? " failed" : ""}]`;
    const args = Array.isArray(m.status?.args) ? m.status.args.map(String) : undefined;
    if (!args) return `${e.role} listed (no args shown)${at}`;
    // The value right after a flag (`--threads 4`, `-t 4`, or `--threads=4`).
    const after = (...flags: string[]) => {
      for (let i = 0; i < args.length; i++) {
        const a = args[i]!;
        for (const fl of flags) {
          if (a === fl) return args[i + 1];
          if (a.startsWith(`${fl}=`)) return a.slice(fl.length + 1);
        }
      }
      return undefined;
    };
    const base = e.spec.file.split(/[\\/]/).pop() ?? e.spec.file;
    const wrong: string[] = [];
    if (!args.some((a) => a.includes(base))) wrong.push("model");
    const t = after("--threads", "-t");
    if (t !== undefined && t !== String(e.threads)) wrong.push(`threads ${t}≠${e.threads}`);
    const c = after("--ctx-size", "-c");
    if (c !== undefined && c !== String(CTX[e.role])) wrong.push(`ctx ${c}≠${CTX[e.role]}`);
    return wrong.length ? `${e.role} differs: ${wrong.join(", ")}${at}` : `${e.role} ok${at}`;
  });
  return `CPU pool: router started with ${listed}/${entries.length} preset models (${parts.join("; ") || "none"}).`;
}

/**
 * Whether a llama.cpp build has router mode.
 *
 * @param version - The build tag, e.g. `b12110`.
 */
export function hasRouterMode(version: string | undefined): boolean {
  const n = Number(/b(\d+)/.exec(version ?? "")?.[1]);
  return Number.isFinite(n) && n >= ROUTER_BUILD;
}

/**
 * The X3D chip's CCD without the extra cache, as llama.cpp's `--cpu-range` (logical CPUs): on a two-CCD X3D (12 or 16
 * cores) Windows and Linux number the cache CCD first, so the plain one is the upper half. Undefined elsewhere.
 *
 * @param model - The processor's name.
 * @param physical - Physical cores.
 * @param logical - Logical processors.
 */
export function plainCcdRange(model: string, physical: number, logical: number): string | undefined {
  // X3D2 chips have the extra cache on both CCDs: nothing to keep apart.
  if (!/X3D(?!2)/i.test(model) || physical < 12) return undefined;
  return `${Math.floor(logical / 2)}-${logical - 1}`;
}

let physicalCache: number | undefined;

/** The processor's physical cores (read once; half the logical ones when it cannot be read). */
export async function physicalCores(): Promise<number> {
  if (physicalCache) return physicalCache;
  const logical = cpus().length || 1;
  let n: number | undefined;
  try {
    if (platform() === "linux") {
      const ids = new Set<string>();
      for (const d of readdirSync("/sys/devices/system/cpu").filter((x) => /^cpu\d+$/.test(x))) {
        const f = `/sys/devices/system/cpu/${d}/topology/core_cpus_list`;
        if (existsSync(f)) ids.add(readFileSync(f, "utf8").trim());
      }
      n = ids.size || undefined;
    } else if (platform() === "darwin") {
      n = Number((await promisify(execFile)("sysctl", ["-n", "hw.physicalcpu"])).stdout.trim()) || undefined;
    } else if (platform() === "win32") {
      const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", "(Get-CimInstance Win32_Processor | Measure-Object -Property NumberOfCores -Sum).Sum"], { windowsHide: true, timeout: 15_000 });
      n = Number(stdout.trim()) || undefined;
    }
  } catch {
    n = undefined;
  }
  physicalCache = n ?? (logical >= 4 ? Math.floor(logical / 2) : logical);
  return physicalCache;
}

/** Lowers a process to below-normal priority (Windows) / nice 10 (Linux, macOS); ignored when not allowed. */
function lowPriority(pid: number | undefined): void {
  if (!pid) return;
  try {
    setPriority(pid, osConstants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    /* not allowed: llama.cpp's own --prio -1 still lowers its threads */
  }
}

/** Waits until `ok()` is true (polls every half second) or the time is up. */
async function until(ok: () => Promise<boolean>, ms: number, failed?: () => string | undefined): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const why = failed?.();
    if (why) throw new Error(why);
    if (await ok().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`not ready after ${Math.round(ms / 1000)} s`);
}

/** llama.cpp's router mode: one process, a child per loaded role. */
class RouterBackend implements Backend {
  readonly kind = "router" as const;
  private proc?: ChildProcess;
  private port?: number;
  private readonly apiKey = randomBytes(24).toString("hex");
  /** The preset the running router read: role → its args as text, to see when it must be rewritten. */
  private started = new Map<CpuRole, string>();
  private readonly loaded = new Set<CpuRole>();
  private log: string[] = [];

  constructor(private readonly d: { binary: () => string | undefined; dir: string; entries: () => Promise<Array<{ role: CpuRole; spec: RoleSpec; threads: number; cpuRange?: string }>>; logLine: (l: string) => void }) {}

  private get base(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  private headers(): Record<string, string> {
    return { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` };
  }

  /** (Re)starts the router with a preset for every role whose model is on this computer. */
  private async start(): Promise<void> {
    const binary = this.d.binary();
    if (!binary) throw new Error("Install the engine first (Models → Chat).");
    await this.stopAll();
    const entries = await this.d.entries();
    const ini = join(this.d.dir, "cpu-pool", "models.ini");
    await mkdir(join(this.d.dir, "cpu-pool"), { recursive: true });
    await writeFile(ini, presetIni(entries), "utf8");
    this.port ??= await freePort();
    this.log = [];
    const proc = spawn(binary, ["--models-preset", ini, "--models-max", String(CPU_ROLES.length), "--no-models-autoload", "--host", "127.0.0.1", "--port", String(this.port)], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, LLAMA_API_KEY: this.apiKey },
    });
    this.proc = proc;
    // Before any child starts (no autoload): they inherit it.
    lowPriority(proc.pid);
    const keep = (b: Buffer) => {
      this.log.push(...b.toString().split(/\r?\n/).filter(Boolean));
      if (this.log.length > 60) this.log.splice(0, this.log.length - 60);
    };
    proc.stdout?.on("data", keep);
    proc.stderr?.on("data", keep);
    proc.once("exit", () => {
      if (this.proc === proc) {
        this.proc = undefined;
        this.loaded.clear();
      }
    });
    await until(async () => (await fetch(`${this.base}/models`, { headers: this.headers() })).ok, 30_000, () => (proc.exitCode !== null ? `the CPU models' router stopped: ${this.log.slice(-3).join(" | ")}` : undefined));
    this.started = new Map(entries.map((e) => [e.role, presetIni([e])]));
    // Checked once per start: the router lists every preset role with the preset's arguments (a log line, never fatal).
    void fetch(`${this.base}/models`, { headers: this.headers() }).then((r) => r.json()).then((list: unknown) => this.d.logLine(presetCheckLine(list, entries)), () => undefined);
  }

  async load(role: CpuRole, spec: RoleSpec, threads: number): Promise<void> {
    const want = (await this.d.entries()).find((e) => e.role === role) ?? { role, spec, threads };
    want.spec = spec;
    want.threads = threads;
    const differs = this.started.get(role) !== presetIni([want]);
    if (!this.proc || (differs && this.loaded.size === 0)) await this.start();
    else if (differs) {
      // Other models are loaded: the router reads its preset only at start, so this one keeps its old settings
      // (a new model file waits for the others to unload).
      if (!this.started.get(role)?.includes(`model = ${spec.file}\n`)) throw new Error(`The CPU models are busy; the new ${role} model loads when they are idle.`);
      this.d.logLine(`CPU pool: ${role} keeps its earlier threads until the other CPU models unload.`);
    }
    const res = await fetch(`${this.base}/models/load`, { method: "POST", headers: this.headers(), body: JSON.stringify({ model: role }) });
    if (!res.ok && !/already/i.test(await res.text())) throw new Error(`The CPU models' router refused to load ${role} (${res.status}).`);
    await until(async () => {
      const list = (await (await fetch(`${this.base}/models`, { headers: this.headers() })).json()) as { data?: Array<{ id: string; status?: { value?: string; failed?: boolean } }> };
      const m = list.data?.find((x) => x.id === role);
      if (m?.status?.failed) throw new Error(`the ${role} model failed to start`);
      return m?.status?.value === "loaded" || m?.status?.value === "sleeping";
    }, 180_000);
    this.loaded.add(role);
  }

  async unload(role: CpuRole): Promise<void> {
    this.loaded.delete(role);
    if (!this.proc) return;
    await fetch(`${this.base}/models/unload`, { method: "POST", headers: this.headers(), body: JSON.stringify({ model: role }) }).catch(() => undefined);
    // Nothing left: the router itself goes too.
    if (this.loaded.size === 0) await this.stopAll();
  }

  target(role: CpuRole): Target | undefined {
    return this.proc && this.loaded.has(role) ? { baseUrl: `${this.base}/v1`, apiKey: this.apiKey, model: role } : undefined;
  }

  pids(): Map<number, string> {
    const pid = this.proc && this.proc.exitCode === null ? this.proc.pid : undefined;
    return new Map(pid ? [[pid, "router"]] : []);
  }

  async stopAll(): Promise<void> {
    const p = this.proc;
    this.proc = undefined;
    this.loaded.clear();
    this.started.clear();
    if (!p || p.exitCode !== null) return;
    p.kill();
    await new Promise((r) => {
      const t = setTimeout(() => (p.kill("SIGKILL"), r(undefined)), 5000);
      p.once("exit", () => (clearTimeout(t), r(undefined)));
    });
  }
}

/** One llama-server per role (builds without router mode). */
class InstancesBackend implements Backend {
  readonly kind = "instances" as const;
  private readonly engines = new Map<CpuRole, LlamaEngine>();

  constructor(private readonly d: { binary: () => string | undefined; dir: string; version?: string | undefined; cpuRange: () => string | undefined }) {}

  async load(role: CpuRole, spec: RoleSpec, threads: number): Promise<void> {
    const binaryPath = this.d.binary();
    if (!binaryPath) throw new Error("Install the engine first (Models → Chat).");
    await this.unload(role);
    // The slot count goes through LlamaEngine's own `parallel`; `--cache-ram 0` stays (no host-RAM prompt cache: it
    // would hold memory outside the pool's budget).
    const args = roleArgs(role, spec, threads, this.d.cpuRange()).filter(([k]) => k !== "parallel").flatMap(([k, v]) => (v === "true" ? [`--${k}`] : [`--${k}`, v]));
    const e = new LlamaEngine({ label: `CPU pool: ${role}`, dir: this.d.dir, binaryPath, ...(this.d.version ? { version: this.d.version } : {}), port: await freePort(), args, parallel: 1, ramCache: false });
    this.engines.set(role, e);
    try {
      await e.load(spec.file, { kind: "request", by: `the CPU pool's ${role} role` }, 180_000);
    } catch (err) {
      this.engines.delete(role);
      throw err;
    }
    lowPriority(e.pid);
  }

  async unload(role: CpuRole): Promise<void> {
    const e = this.engines.get(role);
    this.engines.delete(role);
    await e?.stop("CPU pool: unloaded");
  }

  target(role: CpuRole): Target | undefined {
    const e = this.engines.get(role);
    return e?.status().running ? { baseUrl: e.baseUrl, apiKey: e.apiKey, model: role } : undefined;
  }

  pids(): Map<number, string> {
    const out = new Map<number, string>();
    for (const [role, e] of this.engines) if (e.pid) out.set(e.pid, role);
    return out;
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.engines.keys()].map((r) => this.unload(r)));
  }
}

/** The pool with its engine, and the calls the watchdog, the translator and embeddings make. */
export interface CpuModels {
  pool: CpuPool;
  /** Which engine runs the models now. */
  kind(): "router" | "instances";
  /** Whether the pool is on (Settings). */
  enabled(): boolean;
  /** A chat completion on a role's model through the pool's queue; the answer text. With `schema`, held to that JSON schema; with `onText`, streamed (the text so far each time it grows). */
  complete(role: CpuRole, messages: CpuMessage[], o: { maxTokens?: number; temperature?: number; schema?: Record<string, unknown>; onText?: (soFar: string) => void }, signal?: AbortSignal): Promise<string>;
  /** The same as {@link complete}, with the tokens written and the engine's own writing speed (for the benchmark). */
  completeUsage(role: CpuRole, messages: CpuMessage[], o: { maxTokens?: number; temperature?: number; schema?: Record<string, unknown>; onText?: (soFar: string) => void }, signal?: AbortSignal): Promise<{ text: string; tokens: number; perSecond?: number }>;
  /**
   * The role the chat gate's jobs run on: `chat` when the gate's model is the same file as the chat role's (one copy
   * of the 2B serves both, as the WORK_LIST asks), else its own `gate` role. Undefined when it has no model here.
   */
  gateRole(): Promise<CpuRole | undefined>;
  /** The gate model's GGUF file name (for the chat's model picker); undefined when it has no model here. */
  gateFile(): Promise<string | undefined>;
  /**
   * The role whose model is this file (watchdog, then chat, then gate), so another user of the same small model (the
   * task dispatcher) asks that copy instead of starting its own. Undefined when the pool is off or no role has it.
   *
   * @param file - A model's full path.
   */
  roleFor(file: string): Promise<CpuRole | undefined>;
  /** Embeddings through the pool's queue. */
  embed(input: string[], signal?: AbortSignal): Promise<number[][]>;
  /** The translator's model file the next translation loads (set by the translator). */
  useTranslator(file: string): void;
  /** Whether the translator should run on the processor now (the setting, and for "auto" a game or the main model). */
  translatorOnCpu(mainLoaded: boolean): Promise<boolean>;
  /** The X3D plain-CCD range when this processor has one. */
  pinnable(): string | undefined;
  /**
   * Every llama-server on this computer with its real memory and owner (llama-procs.ts), biggest first.
   *
   * @param fresh - Read the processes now (the card's view); else the last reading, when it is younger than {@link PROCS_CACHE_MS}.
   */
  procs(fresh?: boolean): Promise<ProcView[]>;
  /**
   * Stops a llama-server that is not KesherAI's (the card's one-tap Stop): only one the fresh list shows as `other`
   * or `orphan`, never a pid from outside as is.
   *
   * @returns Whether it was stopped.
   */
  stopProc(pid: number): Promise<boolean>;
  stop(): Promise<void>;
}

/**
 * Builds the pool.
 *
 * @param p.config - The settings (`cpuPool`, `guard` idle minutes, the engine's version).
 * @param p.enginesDir - The engines folder (the router's preset goes in `cpu-pool/`).
 * @param p.binary - The main engine's llama-server (undefined until installed).
 * @param p.files - Each role's GGUF file, when it is on this computer.
 * @param p.games - Who plays (the shared game signal's answer, game-signal.ts); background roles wait meanwhile.
 * @param p.log - Logs a line.
 */
export async function buildCpuModels(p: {
  config: KesherConfig;
  enginesDir: string;
  binary: () => string | undefined;
  files: { [R in CpuRole]?: () => string | undefined | Promise<string | undefined> };
  games: Pick<GameWatch, "running">;
  log: (line: string) => void;
}): Promise<CpuModels> {
  const cfg = () => p.config.cpuPool;
  const physical = await physicalCores();
  const model = cpus()[0]?.model ?? "";
  const plain = plainCcdRange(model, physical, cpus().length);
  const cpuRange = () => pinRange(cfg().pinCcd, plain);
  let translatorFile: string | undefined;
  // Whether the gate's jobs run on the chat role's copy (gateRole): then that copy stays loaded while the gate is on.
  let gateOnChat = false;
  const spec = async (role: CpuRole): Promise<RoleSpec | undefined> => {
    const file = role === "translator" ? (translatorFile ?? (await p.files.translator?.())) : await p.files[role]?.();
    if (!file || !existsSync(file)) return undefined;
    // The file is mapped into memory whole, plus its context and buffers (measured on the PC: a 2B Q4 at 4K ≈ +300 MB).
    const mb = statSync(file).size / 1024 ** 2;
    const threads = role === "gate" ? p.config.gate.threads : 0;
    return { file, ramMb: Math.round(mb * 1.1 + (CTX[role] >= 8192 ? 500 : 300)), ...(role === "embeddings" ? { embeddings: true } : {}), ...(threads > 0 ? { threads } : {}) };
  };
  const settings = (): PoolSettings => ({
    maxGenerating: cfg().maxGenerating,
    ramBudgetMb: cfg().ramBudgetMb || Math.round(totalmem() / 1024 ** 2 / 4),
    // Models off unless a job needs them (Roee, 7.12): each unloads after its idle minutes. Only "Keep models loaded"
    // keeps the gate's model (and the chat role's copy it runs on) loaded while the gate is on; the full game mode
    // still unloads it. The watchdog keeps its own floor (WATCHDOG_MIN_IDLE): it checks a run every few minutes.
    idleMinutes: (() => {
      const keep = cfg().keepLoaded && p.config.gate.on;
      return { gate: keep ? 0 : idleWithFloor(cfg().idleGate), chat: keep && gateOnChat ? 0 : idleWithFloor(cfg().idleChat), watchdog: idleWithFloor(cfg().idleWatchdog, WATCHDOG_MIN_IDLE), translator: idleWithFloor(p.config.guard.idleTranslator ?? 5), embeddings: idleWithFloor(p.config.guard.idleEmbeddings ?? 5) };
    })(),
  });
  // Pinned to the plain CCD: the budget is that CCD's cores (the game keeps the cache CCD).
  const cores = () => (cpuRange() ? Math.floor(physical / 2) + 1 : physical);
  // The router's preset needs the pool's thread counts, and the pool needs the router: made just below.
  const ref: { pool?: CpuPool } = {};
  const entries = async () => {
    const out: Array<{ role: CpuRole; spec: RoleSpec; threads: number; cpuRange?: string }> = [];
    for (const role of CPU_ROLES) {
      const s = await spec(role);
      const range = cpuRange();
      if (s) out.push({ role, spec: s, threads: ref.pool!.threadsFor(role), ...(range ? { cpuRange: range } : {}) });
    }
    return out;
  };
  const router = new RouterBackend({ binary: p.binary, dir: p.enginesDir, entries, logLine: p.log });
  const instances = new InstancesBackend({ binary: p.binary, dir: p.enginesDir, version: p.config.engines.llamaVersion, cpuRange });
  let backend: Backend = hasRouterMode(p.config.engines.llamaVersion) ? router : instances;
  const engine: PoolEngine = {
    load: async (role, s, threads) => {
      try {
        await backend.load(role, s, threads);
      } catch (e) {
        // The router did not start (an unexpected build): one server per role from now on.
        if (backend !== router || /busy/.test(String(e))) throw e;
        p.log(`CPU pool: router mode did not start (${e instanceof Error ? e.message : String(e)}); one llama-server per model instead.`);
        await router.stopAll();
        backend = instances;
        await backend.load(role, s, threads);
      }
    },
    unload: async (role) => {
      await backend.unload(role);
      // A child the router did not stop shows up (and an orphan is stopped) a few seconds later.
      setTimeout(() => void sample().catch(() => undefined), 3000).unref?.();
    },
  };
  // The processes' real memory (llama-procs.ts): read every minute while a model is loaded, every 5 minutes otherwise
  // (and at start), so the budget counts what they really hold and an orphan left by a crash, a restart of the server
  // or an update is stopped.
  let last: { at: number; views: ProcView[] } = { at: 0, views: [] };
  const rss = new Map<CpuRole, number>();
  const roleOfModel = (file: string): string | undefined => {
    const lower = file.toLowerCase();
    return ref.pool?.status().roles.find((r) => r.state !== "unloaded" && r.model?.toLowerCase() === lower)?.role;
  };
  // Who runs each one, why and since when (Roee, 7.12: a load must never be a mystery).
  const named = (v: ProcView): ProcView => {
    const roles = ref.pool?.status().roles ?? [];
    if (v.owner === "pool") {
      const r = roles.find((x) => x.role === v.role);
      return { ...v, who: `CPU pool: ${v.role ?? "?"}`, ...(r?.since ? { since: r.since } : {}) };
    }
    const e = LlamaEngine.running.get(v.pid);
    if (!e) return v;
    const why = e.why ? `${e.why.kind}${e.why.helper ? `: ${e.why.helper}` : ""}${e.why.chats?.length ? ` (${e.why.chats.length} chat${e.why.chats.length > 1 ? "s" : ""})` : ""}` : undefined;
    return { ...v, who: e.label, since: e.why?.at ?? e.at, ...(why ? { why } : {}) };
  };
  // One reading at a time: the Processor card, the CPU models card and the lifecycle card poll together, and each reading
  // starts PowerShell on Windows (scan 07.12), so callers that arrive meanwhile share the reading in progress.
  let reading: Promise<ProcView[]> | undefined;
  const sample = (): Promise<ProcView[]> => (reading ??= readProcs().finally(() => (reading = undefined)));
  const readProcs = async (): Promise<ProcView[]> => {
    const raw = await listLlamaServers();
    const bin = p.binary();
    // Only KesherAI's own llama-server (in its engines folder) is ever stopped by itself as an orphan.
    const ours = ownProgram([p.enginesDir, bin ? dirname(bin) : undefined]);
    const views = classifyProcs(raw, { selfPid: process.pid, poolPids: backend.pids(), alive: pidAlive, roleOfModel, ours }).map(named);
    rss.clear();
    for (const v of views) if (v.owner === "pool" && v.role && v.role !== "router" && (CPU_ROLES as readonly string[]).includes(v.role)) rss.set(v.role as CpuRole, (rss.get(v.role as CpuRole) ?? 0) + v.rssMb);
    const reaped = await reapOrphans(views);
    if (reaped.length) p.log(`stopped ${reaped.length} llama-server(s) left by an earlier run: ${reaped.map((v) => `${v.model ?? "?"} (${v.rssMb} MB)`).join(", ")}`);
    const cut = await ref.pool?.enforceBudget().catch(() => []);
    if (cut?.length) p.log(`unloaded ${cut.join(", ")} to keep to the memory budget`);
    // The cached reading leaves out what was just stopped, so the card does not show it for the next seconds.
    const kept = reaped.length ? views.filter((v) => v.owner !== "orphan") : views;
    last = { at: Date.now(), views: kept };
    return kept;
  };
  const pool = (ref.pool = new CpuPool({ engine, spec, settings, get cores() { return cores(); }, log: p.log, rssMb: (role) => rss.get(role) }));
  let ticks = 0;
  const watch = setInterval(() => {
    ticks++;
    if (pool.active || ticks % 5 === 0) void sample().catch(() => undefined);
  }, 60_000);
  watch.unref?.();
  // At start: what an earlier run left (the supervisor's restart and an update end the server without its children).
  setTimeout(() => void sample().catch(() => undefined), 5000).unref?.();
  // The game watch only while something is loaded or waiting (it lists the running programs every 30 seconds).
  const poll = setInterval(() => {
    if (!pool.active) return void pool.setPlaying(false);
    void p.games.running().then((g) => pool.setPlaying(g.length > 0), () => undefined);
  }, 30_000);
  poll.unref?.();
  const call = async <T>(role: CpuRole, path: string, body: Record<string, unknown>, signal: AbortSignal | undefined, read: (res: Response, report: (n: number) => void) => T | Promise<T>): Promise<T> =>
    pool.run(role, async (ctx) => {
      const t = backend.target(role);
      if (!t) throw new Error(`The ${role} model is not loaded.`);
      const res = await fetch(`${t.baseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${t.apiKey}` }, body: JSON.stringify({ model: t.model, ...body }), ...(signal ? { signal } : {}) });
      if (!res.ok) throw new Error(`The ${role} model answered ${res.status}`);
      return read(res, ctx.report);
    }, signal);
  // A reader of a plain JSON answer.
  const viaJson = <T>(fn: (json: unknown, report: (n: number) => void) => T) => async (res: Response, report: (n: number) => void): Promise<T> => fn(await res.json(), report);
  const completeUsage: CpuModels["completeUsage"] = (role, messages, o, signal) =>
    call(role, "/chat/completions", { messages, temperature: o.temperature ?? 0.2, ...(o.maxTokens ? { max_tokens: o.maxTokens } : {}), chat_template_kwargs: { enable_thinking: false }, ...(o.schema ? { response_format: { type: "json_schema", json_schema: { name: "answer", schema: o.schema } } } : {}), ...(o.onText ? { stream: true, stream_options: { include_usage: true } } : {}) }, signal, async (res, report) => {
      // Streamed when the caller shows the answer while it is written (the Task chat on the phone).
      if (o.onText && res.body) {
        const r = await readChatStream(res.body, o.onText, signal);
        if (r.tokens) report(r.tokens);
        return r;
      }
      const json: unknown = await res.json();
      const j = json as { choices?: Array<{ message?: { content?: string } }>; usage?: { completion_tokens?: number }; timings?: { predicted_per_second?: number } };
      if (j.usage?.completion_tokens) report(j.usage.completion_tokens);
      const perSecond = j.timings?.predicted_per_second;
      return { text: j.choices?.[0]?.message?.content ?? "", tokens: j.usage?.completion_tokens ?? 0, ...(perSecond ? { perSecond } : {}) };
    });
  return {
    pool,
    kind: () => backend.kind,
    enabled: () => cfg().enabled,
    complete: (role, messages, o, signal) => completeUsage(role, messages, o, signal).then((r) => r.text),
    completeUsage,
    embed: (input, signal) =>
      call("embeddings", "/embeddings", { input }, signal, viaJson((json, report) => {
        const j = json as { data?: Array<{ index?: number; embedding: number[] }>; usage?: { prompt_tokens?: number } };
        if (j.usage?.prompt_tokens) report(j.usage.prompt_tokens);
        const data = [...(j.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        if (data.length !== input.length) throw new Error(`The embedding model returned ${data.length} vectors for ${input.length} texts.`);
        return data.map((d) => d.embedding);
      })),
    gateRole: async () => {
      const gate = await spec("gate");
      if (!gate) return undefined;
      // The same file as the chat role's, with no thread cap of its own: one copy serves both.
      gateOnChat = gate.file === (await spec("chat"))?.file && !gate.threads;
      return gateOnChat ? "chat" : "gate";
    },
    gateFile: async () => (await spec("gate"))?.file.split(/[\\/]/).pop(),
    roleFor: async (file) => {
      if (!cfg().enabled) return undefined;
      const same = (a: string) => a.replace(/\\/g, "/").toLowerCase() === file.replace(/\\/g, "/").toLowerCase();
      for (const role of ["watchdog", "chat", "gate"] as const) {
        const s = await spec(role);
        // A gate on the chat role's file is found as `chat` first, so `gate` here is its own copy.
        if (s && same(s.file)) return role;
      }
      return undefined;
    },
    useTranslator: (file) => void (translatorFile = file),
    translatorOnCpu: async (mainLoaded) => {
      const device = cfg().enabled ? cfg().translatorDevice : "gpu";
      if (device !== "auto") return device === "cpu";
      return mainLoaded || (await p.games.running().catch(() => [])).length > 0;
    },
    pinnable: () => plain,
    procs: async (fresh) => (fresh || Date.now() - last.at > PROCS_CACHE_MS ? sample() : last.views),
    stopProc: async (pid) => {
      const v = (await sample()).find((x) => x.pid === pid);
      if (!v || (v.owner !== "other" && v.owner !== "orphan")) return false;
      await stopProcessTree(pid);
      p.log(`stopped a llama-server that was not KesherAI's (${v.model ?? "?"}, ${v.rssMb} MB) on the user's tap`);
      return true;
    },
    stop: async () => {
      clearInterval(poll);
      clearInterval(watch);
      await pool.stop();
      await backend.stopAll();
    },
  };
}
