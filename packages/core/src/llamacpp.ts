import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import type { ProgramHost } from "./kesherd-engine.js";
import { randomBytes } from "node:crypto";
import { createConnection, createServer } from "node:net";
import { chmod, mkdir, readdir, rm, stat } from "node:fs/promises";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { totalmem } from "node:os";
import { parseFit, parseFitPrint, type FitPlan } from "./fit-preview.js";
import { mtpLayers } from "./gguf.js";
import type { DownloadJob, DownloadManager } from "@kesher/downloads";
import { userChoseGpus, type GpuPlan } from "./gpus.js";
import { withModelArgs, readGgufMoeHeader, isMoeHeader, planMoeOffload, chooseKvProfile, type MoeMachine, type GgufMoeHeader } from "@kesher/shared";
import { detectHardwareCached } from "@kesher/downloads";
import { availableParallelism } from "node:os";
import { loadAllowed, refusalText, LoadRefusedError, type LoadContext } from "./load-rules.js";

/** Platform facts that decide which llama.cpp build to download. */
export interface PlatformInfo {
  platform: NodeJS.Platform;
  arch: string;
  /** Whether an NVIDIA GPU was found (then the CUDA build is used). */
  nvidia: boolean;
  /**
   * Whether an AMD or Intel card (or an NVIDIA card with no CUDA build here) can run on Vulkan. On Linux this
   * also needs Vulkan's loader (libvulkan.so.1); without it the processor build is used and the label says
   * what to install.
   */
  vulkan?: boolean;
  /** A graphics card is there but Linux has no Vulkan loader: what to tell the user. */
  vulkanMissing?: boolean;
  /** The processor's name (a Snapdragon gets the Windows arm64 build, also when the app runs as x64). */
  cpu?: string;
  /** With `vulkanMissing`: the command that installs Vulkan on this distribution. */
  vulkanHint?: string;
}

function osRelease(): string {
  try {
    return readFileSync("/etc/os-release", "utf8");
  } catch {
    return "";
  }
}

/** Where Vulkan drivers register themselves on Linux (one JSON file each: radeon_icd…, intel_icd…, nvidia_icd…). */
const VULKAN_ICD_DIRS = ["/usr/share/vulkan/icd.d", "/etc/vulkan/icd.d", "/usr/local/share/vulkan/icd.d"];

/** @returns The Vulkan driver files on this Linux computer. */
export function vulkanIcds(list: (dir: string) => string[] = (d) => { try { return readdirSync(d); } catch { return []; } }): string[] {
  return VULKAN_ICD_DIRS.flatMap((d) => list(d).filter((f) => f.endsWith(".json")));
}

/**
 * What to install for Vulkan on this Linux distribution (Arch and CachyOS, Debian and Ubuntu, Fedora, openSUSE).
 *
 * @param vendor - The card's maker.
 * @param osRelease - The text of /etc/os-release.
 * @returns The command.
 */
export function vulkanInstallHint(vendor: string, osRelease: string): string {
  const id = `${/^ID=(.*)$/m.exec(osRelease)?.[1] ?? ""} ${/^ID_LIKE=(.*)$/m.exec(osRelease)?.[1] ?? ""}`.replace(/"/g, "").toLowerCase();
  const amd = vendor !== "intel";
  if (/arch|cachyos|manjaro|endeavour/.test(id)) return `sudo pacman -S --needed vulkan-icd-loader ${amd ? "vulkan-radeon" : "vulkan-intel"}`;
  if (/fedora|rhel|centos|nobara/.test(id)) return "sudo dnf install mesa-vulkan-drivers vulkan-loader";
  if (/suse/.test(id)) return "sudo zypper install libvulkan1 libvulkan_radeon libvulkan_intel";
  return "sudo apt install mesa-vulkan-drivers libvulkan1";
}

/** Common places of Vulkan's loader on Linux (distributions differ). */
const VULKAN_LOADERS = ["/usr/lib/x86_64-linux-gnu/libvulkan.so.1", "/usr/lib/aarch64-linux-gnu/libvulkan.so.1", "/usr/lib64/libvulkan.so.1", "/usr/lib/libvulkan.so.1", "/lib/x86_64-linux-gnu/libvulkan.so.1", "/usr/local/lib/libvulkan.so.1"];

/**
 * The facts that decide which llama.cpp build this computer gets.
 *
 * @param hw - Its hardware.
 * @param hasFile - For tests.
 * @returns Platform facts.
 */
export function enginePlatform(hw: { gpus: Array<{ vendor?: string; name: string; vramTotal: number }>; cpu: string }, hasFile: (p: string) => boolean = existsSync): PlatformInfo {
  const nvidia = hw.gpus.some((g) => g.vendor === "nvidia" || /nvidia|geforce|rtx|gtx|quadro|tesla/i.test(g.name));
  // A card with memory of its own, or Intel Arc (its memory is not always reported). Built-in graphics alone are
  // not faster than the processor for this.
  const other = hw.gpus.some((g) => (g.vendor === "amd" || g.vendor === "intel") && (g.vramTotal >= 2 * 1024 ** 3 || /arc|radeon rx|radeon pro|instinct/i.test(g.name)));
  // On Linux: the loader, and a driver for the card (Mesa's RADV for AMD, ANV for Intel; NVIDIA brings its own).
  const icds = process.platform === "linux" ? vulkanIcds() : [];
  const vendorIcd = (v: string) => (v === "amd" ? icds.some((f) => /radeon|amd/i.test(f)) : v === "intel" ? icds.some((f) => /intel/i.test(f)) : true);
  const cardVendor = hw.gpus.find((g) => g.vendor === "amd" || g.vendor === "intel")?.vendor ?? "";
  const loader = process.platform !== "linux" || (VULKAN_LOADERS.some((f) => hasFile(f)) && (nvidia || !cardVendor || vendorIcd(cardVendor) || icds.length === 0));
  const gpu = nvidia || other;
  // Windows on Snapdragon runs this app as x64 (emulated); the engine runs natively as arm64.
  const arm = process.platform === "win32" && (/snapdragon|qualcomm/i.test(hw.cpu) || process.env.PROCESSOR_ARCHITEW6432 === "ARM64" || process.env.PROCESSOR_ARCHITECTURE === "ARM64");
  return {
    platform: process.platform,
    arch: arm ? "arm64" : process.arch,
    nvidia,
    vulkan: gpu && loader,
    ...(gpu && !loader ? { vulkanMissing: true, vulkanHint: vulkanInstallHint(cardVendor, osRelease()) } : {}),
    cpu: hw.cpu,
  };
}

/** The release files to download for this computer. */
export interface LlamaAssets {
  /** The llama.cpp binaries. */
  main: string;
  /** CUDA runtime libraries, needed next to the CUDA build on Windows and Linux. */
  runtime?: string;
  /** Human description, e.g. "Windows, CUDA 12". */
  label: string;
}

/**
 * Picks the llama.cpp release files for a platform. Release file names look
 * like `llama-b12110-bin-win-cuda-12.4-x64.zip`; matching ignores the build
 * number so new releases keep working.
 *
 * CUDA 12 is preferred over 13 on NVIDIA because it works with older drivers.
 * Without NVIDIA, Windows gets the Vulkan build (any GPU, falls back to CPU);
 * Linux gets Vulkan for AMD and Intel cards (and NVIDIA without a CUDA build),
 * otherwise the CPU build; macOS the Metal build; Windows on Snapdragon the
 * Adreno build when there is one, else Vulkan arm64.
 *
 * @param names - Asset file names of the release.
 * @param p - Platform facts.
 * @returns The files, or `undefined` if the platform has no build.
 */
export function pickLlamaAssets(names: string[], p: PlatformInfo): LlamaAssets | undefined {
  const find = (re: RegExp) => names.find((n) => re.test(n));
  const arch = p.arch === "arm64" ? "arm64" : "x64";
  const cuda = (os: "win" | "ubuntu") => {
    for (const major of ["12", "13"]) {
      const main = find(new RegExp(`^llama-b\\d+-bin-${os}-cuda-(${major}\\.[\\d.]+)-${arch}\\.(zip|tar\\.gz)$`));
      if (!main) continue;
      const version = /cuda-([\d.]+)-/.exec(main)?.[1] ?? "";
      const runtime = find(new RegExp(`^cudart-llama-(b\\d+-)?bin-${os}-cuda-${version.replace(/\./g, "\\.")}-${arch}\\.(zip|tar\\.gz)$`));
      return { main, ...(runtime ? { runtime } : {}), label: `CUDA ${version}` };
    }
    return undefined;
  };
  if (p.platform === "win32") {
    if (p.nvidia && arch === "x64") {
      const c = cuda("win");
      if (c) return { ...c, label: `Windows, NVIDIA ${c.label}` };
    }
    // Snapdragon: llama.cpp's build for its Adreno graphics (OpenCL), when the release has one.
    if (arch === "arm64" && /snapdragon|qualcomm/i.test(p.cpu ?? "")) {
      const adreno = find(/^llama-b\d+-bin-win-.*(opencl|adreno).*arm64\.zip$/i);
      if (adreno) return { main: adreno, label: "Windows on Snapdragon, Adreno (OpenCL)" };
    }
    const vulkan = find(new RegExp(`^llama-b\\d+-bin-win-vulkan-${arch}\\.zip$`));
    if (vulkan) return { main: vulkan, label: "Windows, Vulkan (any GPU)" };
    const cpu = find(new RegExp(`^llama-b\\d+-bin-win-cpu-${arch}\\.zip$`));
    return cpu ? { main: cpu, label: "Windows, CPU" } : undefined;
  }
  if (p.platform === "darwin") {
    const mac = find(new RegExp(`^llama-b\\d+-bin-macos-${arch}\\.(zip|tar\\.gz)$`));
    return mac ? { main: mac, label: `macOS ${arch === "arm64" ? "Apple Silicon (Metal)" : "Intel"}` } : undefined;
  }
  if (p.platform === "linux") {
    if (p.nvidia && arch === "x64") {
      const c = cuda("ubuntu");
      if (c) return { ...c, label: `Linux, NVIDIA ${c.label}` };
    }
    // AMD and Intel cards, and NVIDIA where there is no CUDA build (arm64 such as DGX Spark, or a release without
    // one): Vulkan, which their own drivers provide.
    if (p.vulkan ?? p.nvidia) {
      const vulkan = find(new RegExp(`^llama-b\\d+-bin-ubuntu-vulkan-${arch}\\.(zip|tar\\.gz)$`));
      if (vulkan) return { main: vulkan, label: `Linux, Vulkan (${p.nvidia ? "NVIDIA" : "AMD / Intel"} graphics card)` };
    }
    const cpu = find(new RegExp(`^llama-b\\d+-bin-ubuntu-${arch}\\.(zip|tar\\.gz)$`));
    return cpu ? { main: cpu, label: p.vulkanMissing ? `Linux, CPU (the graphics card needs Vulkan: run "${p.vulkanHint ?? "sudo apt install mesa-vulkan-drivers libvulkan1"}", then restart KesherAI)` : "Linux, CPU" } : undefined;
  }
  return undefined;
}

/** A GitHub release as far as the installer cares. */
interface Release {
  tag_name: string;
  body?: string;
  assets: Array<{ name: string; browser_download_url: string; size: number }>;
}

const GITHUB = "https://api.github.com/repos/ggml-org/llama.cpp/releases";

/**
 * Finds the newest llama.cpp release that has binaries. Stable releases
 * (`v0.9.0`) link to the nightly build (`b12110`) that carries the files;
 * older releases carry the files themselves.
 *
 * @param signal - Abort signal.
 * @returns The release with binaries.
 */
export async function findLlamaRelease(signal?: AbortSignal): Promise<Release> {
  const headers = { accept: "application/vnd.github+json", "user-agent": "KesherAI" };
  const get = async (url: string) => {
    const res = await fetch(url, { headers, signal });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${url}`);
    return (await res.json()) as Release;
  };
  const latest = await get(`${GITHUB}/latest`);
  if (latest.assets.some((a) => a.name.includes("-bin-"))) return latest;
  const nightly = /Nightly build:\*?\*?\s*\[(b\d+)\]/i.exec(latest.body ?? "")?.[1];
  if (nightly) return get(`${GITHUB}/tags/${nightly}`);
  const recent = (await (await fetch(`${GITHUB}?per_page=10`, { headers, signal })).json()) as Release[];
  const withBins = recent.find((r) => r.assets.some((a) => a.name.includes("-bin-")));
  if (!withBins) throw new Error("Could not find a llama.cpp release with downloadable binaries");
  return withBins;
}

function run(cmd: string, args: string[], cwd?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true, stdio: "ignore", ...(cwd ? { cwd } : {}) });
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited with ${code}`))));
  });
}

/**
 * Unpacks a `.zip` or `.tar.gz`. Uses `tar`, which ships with Windows 10+,
 * macOS and Linux (and reads zip files on Windows and macOS); falls back to
 * `unzip` for zip files on Linux.
 *
 * @param archive - File to unpack.
 * @param dest - Target folder (created).
 */
export async function extractArchive(archive: string, dest: string): Promise<void> {
  await mkdir(dest, { recursive: true });
  try {
    // The archive by its bare name from its own folder and the target with forward slashes: GNU tar (Git for Windows,
    // when it comes first on PATH) reads "C:\…" after -f as a remote host and cannot open it after -C; Windows' own
    // bsdtar takes both forms.
    const to = process.platform === "win32" ? resolve(dest).replace(/\\/g, "/") : resolve(dest);
    await run("tar", ["-xf", basename(archive), "-C", to], dirname(archive));
  } catch (err) {
    if (!archive.endsWith(".zip")) throw err;
    await run("unzip", ["-o", "-q", archive, "-d", dest]);
  }
}

async function findFile(dir: string, name: string): Promise<string | undefined> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === name.toLowerCase()) return full;
    if (e.isDirectory()) {
      const found = await findFile(full, name);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * Waits for a download job to finish.
 *
 * @param dm - The download manager.
 * @param id - Job id.
 * @returns The finished job.
 * @throws Error if it failed or was cancelled.
 */
export function waitForDownload(dm: DownloadManager, id: string): Promise<DownloadJob> {
  return new Promise((resolve, reject) => {
    const on = (job: DownloadJob) => {
      if (job.id !== id) return;
      if (job.status === "done") {
        dm.off("update", on);
        resolve(job);
      } else if (job.status === "failed" || job.status === "cancelled") {
        dm.off("update", on);
        reject(new Error(job.error ?? `Download ${job.status}`));
      }
    };
    dm.on("update", on);
  });
}

/** Why the chat model was loaded (shown on screen, so a load nobody expected has a name; Roee, 2026-11-18). */
export type LoadKind = "chosen" | "chat" | "request" | "startup" | "settings" | "update" | "calibration" | "setup" | "benchmark" | "helper";
/** Why it was loaded, and when. */
export interface LoadReason {
  kind: LoadKind;
  /** The chats that needed it ("chat"). */
  chats?: string[];
  /** "helper": the helper's task in a few words, e.g. "fix remote-auth.test.ts". */
  helper?: string;
  /** "helper": its job type. */
  helperKind?: "lookup" | "research" | "build" | "operate" | "external";
  /** "helper": the chat's model coming back after the helper ended. */
  back?: boolean;
  /** Who asked, in a few words, when the kind alone does not say it (e.g. "a course's model"); for the log. */
  by?: string;
  /** The user pressed something for this load (an automatic kind like "request" then counts as the user's; load-rules.ts). */
  byUser?: boolean;
  /** When it was loaded (ms since 1970). */
  at?: number;
}

/** What the UI shows about the built-in engine. */
export interface EngineStatus {
  installed: boolean;
  /** Why the model that is loaded now was loaded, and when. */
  loadedFor?: LoadReason;
  /** The last load the day/game rule refused (load-rules.ts): why a model is not loaded. */
  lastRefusal?: { at: number; text: string };
  /** llama.cpp build installed, e.g. `b12110`. */
  version?: string;
  binaryPath?: string;
  running: boolean;
  /** GGUF file loaded. */
  modelPath?: string;
  /** What the engine is busy with, if anything. */
  job?: { phase: "installing" | "downloading-model" | "loading"; message: string } | { phase: "error"; message: string };
  /** Last lines of llama-server's output. */
  log: string[];
  /** How the graphics cards are used for the loaded model. */
  gpus?: string;
  /** Why the last load stepped the context memory down to 4 bits by itself (`kv-auto`); absent when it did not. */
  kvAutoWhy?: string;
  /** Chats answered at the same time (the setting). */
  parallel: number;
  /** Slots the running server really has (fewer when memory was short). */
  runningParallel?: number;
  /** How fast the model last read a prompt, in tokens a second (slow means the graphics card is too full). */
  promptTps?: number;
  /** The context each chat gets (llama-server's n_ctx_slot). */
  slotTokens?: number;
  /** Multi-token prediction's guesses ahead (the setting; unset: llama.cpp's own). */
  mtpDraft?: number;
  /** Lookup decoding is allowed (the setting; the build may still lack it). */
  lookup?: boolean;
  /** The host-RAM prompt cache is allowed (the setting; the build may still lack it). */
  ramCache?: boolean;
  /** A fixed slot per agent kind (main, helper, other) on one shared context pool (the setting; off by default). */
  kindSlots?: boolean;
}

/** The first build with `--cache-ram` (checked in its common/arg.cpp; b6710 lacks it). */
const RAM_CACHE_BUILD = 6730;
/** The first build taken to have `--kv-unified` (one context pool shared by all slots); checked on the PC with `--help`. */
const KV_UNIFIED_BUILD = 6730;
/** Slots for the agent kinds main, helper and other (SLOT_OF in the providers package). */
const KIND_SLOTS = 3;
/** The first build checked to have `--cache-idle-slots` (b8850 still had the older `--clear-idle`). */
const IDLE_SLOTS_BUILD = 8950;
/** The host-RAM prompt cache KesherAI asks for on a big computer (MiB; llama.cpp's own default is 8192). */
const RAM_CACHE_MIB = 20_480;
/** The least RAM (GB) for {@link RAM_CACHE_MIB}: 20 GB is then under a third of it. */
const RAM_CACHE_MIN_GIB = 63; // 64 GB sticks report a little under 64 GiB to the OS.

/**
 * KesherAI's built-in local engine: installs llama.cpp's `llama-server`
 * from the official GitHub releases (no LM Studio or Ollama needed), then
 * starts and stops it for one GGUF model at a time. The running server is
 * registered as the `llamacpp` provider by the core server.
 */
export class LlamaEngine {
  private proc?: ChildProcess;
  private modelPath?: string;
  private readonly log: string[] = [];
  private job?: EngineStatus["job"];
  /**
   * The key llama-server asks of every request (not /health). Without one it answers any website open in a browser
   * on this computer (it allows every origin), which could use the model and read its answers. Only KesherAI knows it;
   * it goes to the server in its environment, not on its command line.
   */
  readonly apiKey = randomBytes(24).toString("hex");

  /**
   * @param opts.dir - Folder engines are installed into.
   * @param opts.binaryPath - An already installed `llama-server`, if any.
   * @param opts.version - Its build tag.
   * @param opts.port - Port to serve on (localhost only).
   * @param opts.args - Extra arguments from the config.
   * @param opts.label - Who runs it, in a few words (`main chat model`, `task dispatcher`…), shown on the Processor card.
   */
  constructor(
    private readonly opts: { dir: string; binaryPath?: string; version?: string; port: number; args: string[]; label?: string; parallel?: number; mtpDraft?: number; lookup?: boolean; ramCache?: boolean; kindSlots?: boolean; draftModel?: string; fitTargetMiB?: number; kvType?: "f16" | "q8_0" | "q4_0"; kvAuto?: boolean; modelArgs?: (modelPath: string) => string[]; gpuPlan?: (modelPath: string) => Promise<GpuPlan>; onLoad?: (modelPath: string) => void },
  ) {}

  /**
   * Every llama-server this KesherAI started and that still runs: pid → who runs it, why it was loaded and when (the
   * Processor card names each process, so a load is never a mystery; Roee, 7.12).
   */
  static readonly running = new Map<number, { label: string; model: string; at: number; why?: LoadReason }>();

  /** kesherd, when it runs the engine's programs (kesherd-engine.ts); set once by the server, unset: the app does. */
  static host?: ProgramHost;

  /**
   * Starts one of the engine's programs: in {@link host} when it takes it, else here.
   *
   * @param binary - The program.
   * @param args - Its arguments.
   * @param options - How the app starts it itself.
   * @param env - What it gets on top of this process's environment.
   * @returns The process.
   */
  static async program(binary: string, args: string[], options: SpawnOptions, env: Record<string, string> = {}): Promise<ChildProcess> {
    const hosted = LlamaEngine.host ? await LlamaEngine.host(binary, args, env) : undefined;
    return hosted ?? spawn(binary, args, { windowsHide: true, ...options, ...(Object.keys(env).length ? { env: { ...(options.env ?? process.env), ...env } } : {}) });
  }

  /** The setting and the game state the load rule reads (load-rules.ts); set once by the server, unset: nothing is refused. */
  static loadContext?: () => LoadContext | Promise<LoadContext>;
  /** The clock of the load rule (tests set it). */
  static clock: () => Date = () => new Date();
  /** The last refusal of the load rule, one line for the phone. */
  static lastRefusal?: { at: number; text: string };

  /** @returns The engine's state. */
  status(): EngineStatus {
    const installed = !!this.opts.binaryPath && existsSync(this.opts.binaryPath);
    return {
      installed,
      ...(LlamaEngine.lastRefusal ? { lastRefusal: LlamaEngine.lastRefusal } : {}),
      ...(this.opts.version ? { version: this.opts.version } : {}),
      ...(installed ? { binaryPath: this.opts.binaryPath } : {}),
      running: !!this.proc && this.proc.exitCode === null,
      ...(this.modelPath ? { modelPath: this.modelPath } : {}),
      ...(this.modelPath && this.loadedFor ? { loadedFor: this.loadedFor } : {}),
      ...(this.job ? { job: this.job } : {}),
      log: this.log.slice(-60),
      ...(this.gpuSummary ? { gpus: this.gpuSummary } : {}),
      ...(this.kvAutoWhy ? { kvAutoWhy: this.kvAutoWhy } : {}),
      parallel: this.opts.parallel ?? 1,
      ...(this.runningParallel ? { runningParallel: this.runningParallel } : {}),
      ...(this.promptTps !== undefined && this.proc ? { promptTps: this.promptTps } : {}),
      ...(this.slotContext() ? { slotTokens: this.slotContext() } : {}),
      ...(this.opts.mtpDraft !== undefined ? { mtpDraft: this.opts.mtpDraft } : {}),
      lookup: this.opts.lookup !== false,
      ramCache: this.opts.ramCache !== false,
      kindSlots: this.opts.kindSlots === true,
    };
  }

  /** @returns The running server's process id, if any. */
  get pid(): number | undefined {
    return this.proc && this.proc.exitCode === null ? this.proc.pid : undefined;
  }

  /** Slots the running server has (fewer than asked when memory was short). */
  private runningParallel = 0;

  /** Tokens each chat (slot) can hold, as llama-server reported it (`n_ctx_slot`). */
  private slotTokens?: number;

  /** Slots the last started server was given (`-np`/`--parallel` in its arguments; 1 without). */
  private startedSlots = 0;

  /**
   * How many slots (chats held at once, each with its own cached prompt) the running server has, so requests can be
   * pinned to a slot with `id_slot`. Counts the `-np` the server really got, also when the user's own arguments set it.
   *
   * @returns The slot count, or 0 when no server is running.
   */
  slots(): number {
    return this.proc && this.proc.exitCode === null ? this.startedSlots : 0;
  }

  /**
   * The slot count in a llama-server argument list (`-np N` or `--parallel N`; llama.cpp's default is 1).
   *
   * @param args - The server's arguments.
   * @returns The slot count (at least 1).
   */
  static slotsIn(args: string[]): number {
    const i = args.findIndex((a) => a === "-np" || a === "--parallel");
    const n = i >= 0 ? Math.round(Number(args[i + 1])) : 1;
    return Number.isFinite(n) && n >= 1 ? n : 1;
  }

  /** @returns The context each chat gets on the running server: what it said, else its `-c` split over its slots. */
  slotContext(): number | undefined {
    return this.proc && this.proc.exitCode === null ? (this.slotTokens ?? this.argSlotTokens) : undefined;
  }

  /** The slot size from the server's arguments (`-c N` over `-np`), when the log did not say it. */
  private argSlotTokens?: number;

  /**
   * The context of one slot in a llama-server log line. Builds word it differently: `new slot n_ctx_slot = 49152`
   * (older), `new slot, n_ctx = 49152` (newer), and `n_ctx_seq = 49152` from the context set-up (the first one is the
   * main model's). A missed line left the chat at a 22K default and compacted a 48K slot's chat at 22K (PC, 0.6.526).
   *
   * @param line - One line of output.
   * @returns Tokens and whether the line is the slot's own (it wins over `n_ctx_seq`), or undefined.
   */
  static slotFromLog(line: string): { tokens: number; slot: boolean } | undefined {
    const own = /n_ctx_slot = (\d+)|new slot,? n_ctx = (\d+)/.exec(line);
    if (own) return { tokens: Number(own[1] ?? own[2]), slot: true };
    const seq = /n_ctx_seq\s*=\s*(\d+)/.exec(line);
    return seq ? { tokens: Number(seq[1]), slot: false } : undefined;
  }

  /**
   * The slot size from llama-server's arguments: its `-c`/`--ctx-size` over its slots (not divided with a shared
   * `--kv-unified` pool, where each slot may use all of it) (0 means the model's own size,
   * unknown here).
   *
   * @param args - The server's arguments.
   * @returns Tokens per slot, or undefined.
   */
  static slotFromArgs(args: string[]): number | undefined {
    const i = args.findIndex((a) => a === "-c" || a === "--ctx-size");
    const ctx = i >= 0 ? Math.round(Number(args[i + 1])) : 0;
    return Number.isFinite(ctx) && ctx > 0 ? Math.floor(ctx / (args.includes("--kv-unified") || args.includes("-kvu") ? 1 : LlamaEngine.slotsIn(args))) : undefined;
  }

  /** The last prompt-reading speed llama-server reported (see {@link LlamaEngine.promptSpeed}). */
  private promptTps?: number;

  /**
   * The prompt-reading speed in a llama-server log line, if it has one.
   *
   * @param line - One line of output.
   * @returns Tokens a second, or undefined.
   */
  static promptSpeed(line: string): number | undefined {
    const m = /prompt (?:processing|eval time).*?([\d.]+) tokens per second/i.exec(line);
    return m ? Math.round(Number(m[1]) * 10) / 10 : undefined;
  }

  /** @returns How many chats the setting lets the engine answer at once (1 to 8). */
  parallelChats(): number {
    return this.opts.parallel ?? 1;
  }

  /**
   * Sets how many chats are answered at once; applies the next time a model loads.
   *
   * @param n - 1 to 8.
   */
  setParallel(n: number): void {
    this.opts.parallel = Math.min(8, Math.max(1, Math.round(n)));
  }

  /** @returns The OpenAI-compatible base URL of the running server. */
  get baseUrl(): string {
    return `http://127.0.0.1:${this.opts.port}/v1`;
  }

  /**
   * Shows progress in {@link status} while `work` runs; leaves an error
   * message there if it fails.
   *
   * @param phase - What is happening.
   * @param message - Shown to the user.
   * @param work - The work.
   * @returns What `work` returns.
   */
  async track<T>(phase: "installing" | "downloading-model" | "loading", message: string, work: () => Promise<T>): Promise<T> {
    this.job = { phase, message };
    try {
      const result = await work();
      this.job = undefined;
      return result;
    } catch (err) {
      this.job = { phase: "error", message: err instanceof Error ? err.message : String(err) };
      throw err;
    }
  }

  /**
   * Shows an error in {@link status} (for work done outside {@link track}).
   *
   * @param err - What went wrong.
   */
  fail(err: unknown): void {
    this.job = { phase: "error", message: err instanceof Error ? err.message : String(err) };
  }

  /** Why the model now loading is loaded (cleared when the engine stops). */
  loadedFor?: LoadReason;

  /**
   * Adds a line of KesherAI's own to the engine log (shown with llama-server's), e.g. who asked for a load.
   *
   * @param line - The line.
   */
  note(line: string): void {
    this.log.push(`KesherAI: ${line}`);
    if (this.log.length > 400) this.log.splice(0, this.log.length - 400);
  }

  /**
   * Uses a ready llama.cpp build (the CPU one inside the installer) without downloading anything.
   *
   * @param binaryPath - The `llama-server` program.
   * @param version - Its build tag.
   */
  useBundled(binaryPath: string, version: string): void {
    this.opts.binaryPath = binaryPath;
    this.opts.version = version;
  }

  /**
   * Downloads and unpacks the right llama.cpp build for this computer.
   *
   * @param downloads - Where the download shows progress.
   * @param platform - Platform facts.
   * @returns The installed binary and its version.
   */
  async install(downloads: DownloadManager, platform: PlatformInfo): Promise<{ binaryPath: string; version: string; build?: string }> {
    return this.track("installing", "Finding the latest llama.cpp release…", async () => {
      const release = await findLlamaRelease();
      const picked = pickLlamaAssets(release.assets.map((a) => a.name), platform);
      if (!picked) throw new Error(`llama.cpp has no ready-made build for ${platform.platform}/${platform.arch}`);
      const target = join(this.opts.dir, "llama.cpp", release.tag_name);
      await rm(target, { recursive: true, force: true });
      for (const name of [picked.main, picked.runtime].filter((n): n is string => !!n)) {
        const asset = release.assets.find((a) => a.name === name)!;
        this.job = { phase: "installing", message: `Downloading llama.cpp ${release.tag_name} (${picked.label})…` };
        const archive = join(this.opts.dir, "downloads", name);
        const job = downloads.enqueue({ url: asset.browser_download_url, dest: archive, size: asset.size, label: `llama.cpp · ${name}` });
        await waitForDownload(downloads, job.id);
        this.job = { phase: "installing", message: "Unpacking…" };
        await extractArchive(archive, target);
        await rm(archive, { force: true });
      }
      const exe = process.platform === "win32" ? "llama-server.exe" : "llama-server";
      const binaryPath = await findFile(target, exe);
      if (!binaryPath) throw new Error(`The download did not contain ${exe}`);
      if (process.platform !== "win32") await chmod(binaryPath, 0o755);
      this.opts.binaryPath = binaryPath;
      this.opts.version = release.tag_name;
      return { binaryPath, version: release.tag_name, build: picked.label };
    });
  }

  /**
   * The GPU part of the arguments. New llama.cpp builds fit the model to the memory that is free (with other models,
   * games or the editor using the card); "-ngl 99" turns that off and, when the card is full, Windows moves memory to
   * system RAM and everything crawls (found on the PC: self-work waited forever once the embedding model had loaded
   * next to Qwen3 Coder). So the old default "-ngl 99" is dropped on builds that fit by themselves (b7400 and newer),
   * and kept for older ones, which put nothing on the GPU without it.
   *
   * @param args - Arguments from the config.
   * @param version - The build tag, e.g. `b12110`.
   * @returns The arguments to use.
   */
  static gpuArgs(args: readonly string[], version?: string): string[] {
    const fits = LlamaEngine.fits(version);
    const oldDefault = args.length === 2 && args[0] === "-ngl" && args[1] === "99";
    if (fits && oldDefault) return [];
    if (!fits && !args.some((a) => a === "-ngl" || a === "--n-gpu-layers" || a === "--gpu-layers")) return [...args, "-ngl", "99"];
    return [...args];
  }

  /**
   * The sampling settings a model's makers recommend, as server defaults (a chat or persona that sets its own still
   * wins). llama-server's own defaults (temperature 0.8, top-k 40, min-p 0.05) are tuned for chat, not for code.
   *
   * @param modelPath - The model file.
   * @param args - Arguments from the config (a setting given there is kept).
   * @returns Arguments to add.
   */
  static samplingArgs(modelPath: string, args: readonly string[] = []): string[] {
    const name = basename(modelPath).toLowerCase();
    // Qwen3.5/3.6 model cards: thinking mode for precise coding. Qwen3 Coder's card: temperature 0.7, top-p 0.8.
    // Qwen3.8's card: thinking mode at temperature 1.0 (top-p 0.95, top-k 20, min-p 0).
    const rec = /qwen3\.[89]/.test(name)
      ? { "--temp": "1.0", "--top-p": "0.95", "--top-k": "20", "--min-p": "0" }
      : /qwen3\.[5-7]/.test(name)
      ? { "--temp": "0.6", "--top-p": "0.95", "--top-k": "20", "--min-p": "0" }
      : /qwen3-coder/.test(name)
        ? { "--temp": "0.7", "--top-p": "0.8", "--top-k": "20", "--min-p": "0", "--repeat-penalty": "1.05" }
        : undefined;
    if (!rec) return [];
    const aliases: Record<string, string[]> = { "--temp": ["--temp", "--temperature"], "--top-p": ["--top-p"], "--top-k": ["--top-k"], "--min-p": ["--min-p"], "--repeat-penalty": ["--repeat-penalty"] };
    return Object.entries(rec).flatMap(([k, v]) => (aliases[k]!.some((a) => args.includes(a)) ? [] : [k, v]));
  }

  /**
   * The server's arguments without those llama-fit-params refuses (server-only: context checkpoints), so the
   * memory check plans with the same settings the server loads with.
   *
   * @param args - llama-server's arguments.
   * @returns The ones llama-fit-params takes.
   */
  static fitArgs(args: readonly string[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--checkpoint-min-step" || args[i] === "-cms") {
        i++;
        continue;
      }
      out.push(args[i]!);
    }
    return out;
  }

  /**
   * Arguments for hybrid models (Qwen3.5–3.8, Qwen3-Next: recurrent Gated DeltaNet layers). Their state cannot be
   * rolled back, so after a change in the middle of a conversation llama-server resumes from the nearest saved
   * checkpoint, by default at least 8,192 tokens apart. Closer checkpoints (1,024) mean far less to read again on
   * each agent step, for some system memory (see docs/RESEARCH_LOG.md: 53 s per step was found on the PC).
   *
   * @param modelPath - The model file.
   * @param args - Arguments from the config (a setting given there is kept).
   * @param version - The build tag (the flag is in b12110; older builds get nothing).
   * @returns Arguments to add.
   */
  static hybridArgs(modelPath: string, args: readonly string[] = [], version?: string): string[] {
    const build = Number(/^b(\d+)$/.exec(version ?? "")?.[1] ?? 0);
    if (build < 12000 || !/qwen3\.[5-9]|qwen3-?next/i.test(basename(modelPath))) return [];
    return args.some((a) => a === "-cms" || a === "--checkpoint-min-step") ? [] : ["--checkpoint-min-step", "1024"];
  }

  /**
   * Speed features that need no model change, added only on builds that have them and never over the user's own
   * arguments:
   * - `--cache-reuse 256` (b3000+): a changed part in the middle or end of the prompt is shifted in the cached
   *   context instead of the whole prompt being read again (needs `cache_prompt`, which every request sends).
   *   Not with a vision file: llama.cpp turns it off for pictures anyway.
   * - `--spec-type ngram-simple` (b12000+, like multi-token prediction's flags): the server guesses the next words
   *   from text that already appeared in the chat and the model checks them (no draft model, no extra memory).
   *   Not when speculative decoding is already set (multi-token prediction, a draft model, the user's own).
   *
   * @param args - The full argument list the server will get.
   * @param version - The build tag, e.g. `b12110`.
   * - `--cache-ram 20480` (b6730+) when the computer has 64 GB of RAM or more: prompts of chats that left a slot
   *   (another chat, self-work, a helper) are kept in 20 GB of host RAM instead of llama.cpp's default 8 GB, so
   *   coming back to one reads its prompt from RAM instead of processing it again. With `--cache-idle-slots`
   *   (b8950+; llama.cpp's default there, set so it stays on) a finished slot is saved to that cache when a new task
   *   takes it. The "Keep chats' prompts in RAM" setting off sends `--cache-ram 0` (no host-RAM cache at all).
   *
   * @param args - The full argument list the server will get.
   * @param version - The build tag, e.g. `b12110`.
   * @param opts.lookup - The "Speed up with lookup decoding" setting (default on).
   * @param opts.vision - Whether a vision file (`--mmproj`) is used.
   * @param opts.ramCache - The "Keep chats' prompts in RAM" setting (default on).
   * @param opts.ramGiB - The computer's RAM in GB (default: this computer's).
   * @param opts.kindSlots - The "fixed slot per agent kind" setting (default off): see {@link LlamaEngine.kindSlotArgs}.
   * @param opts.draftModel - Path to a draft model (e.g. 0.5B) for speculative decoding; undefined means off.
   * @param opts.temp - The sampling temperature of this turn; speculative decoding is disabled above 0.8.
   * @param opts.strictJson - True when the turn demands strict JSON or tool-call output (speculative decoding hurts reliability there).
   * @returns The arguments to add and a short list of the features turned on (for the log).
   */
  static speedArgs(args: readonly string[], version: string | undefined, opts: { lookup?: boolean; vision?: boolean; ramCache?: boolean; ramGiB?: number; kindSlots?: boolean; draftModel?: string; temp?: number; strictJson?: boolean } = {}): { args: string[]; features: string[] } {
    const build = Number(/^b(\d+)$/.exec(version ?? "")?.[1] ?? 0);
    const add: string[] = [];
    const features: string[] = [];
    if (build >= 3000 && !opts.vision && !args.some((a) => a === "--cache-reuse")) {
      add.push("--cache-reuse", "256");
      features.push("prompt reuse");
    }
    const spec = args.some((a) => a.startsWith("--spec") || a === "-md" || a === "--model-draft");
    const draftAllowed = !opts.vision && (opts.temp ?? 0) <= 0.8 && !opts.strictJson;
    if (opts.draftModel && draftAllowed && !spec) {
      add.push("-md", opts.draftModel);
      features.push(`draft model ${basename(opts.draftModel)}`);
    }
    if (build >= 12000 && opts.lookup !== false && !opts.vision && !spec && !(opts.draftModel && draftAllowed)) {
      add.push("--spec-type", "ngram-simple", "--spec-draft-n-max", "16");
      features.push("lookup decoding");
    }
    const userCache = args.some((a) => a === "--cache-ram" || a === "-cram");
    if (build >= RAM_CACHE_BUILD && !userCache) {
      const ramGiB = opts.ramGiB ?? totalmem() / 1024 ** 3;
      if (opts.ramCache === false) {
        add.push("--cache-ram", "0");
        features.push("RAM prompt cache off");
      } else if (ramGiB >= RAM_CACHE_MIN_GIB) {
        add.push("--cache-ram", String(RAM_CACHE_MIB));
        if (build >= IDLE_SLOTS_BUILD && !args.some((a) => a.endsWith("cache-idle-slots"))) add.push("--cache-idle-slots");
        features.push(`RAM prompt cache ${RAM_CACHE_MIB / 1024} GB`);
      }
    }
    const kind = LlamaEngine.kindSlotArgs(args, build, opts.kindSlots === true);
    if (kind.length) {
      add.push(...kind);
      features.push(`a slot per agent kind (${KIND_SLOTS})`);
    }
    return { args: add, features };
  }

  /**
   * The speculative-decoding hints {@link speedArgs} reads from the server's own arguments: the temperature
   * (`--temp` only; `-t` is the thread count) and whether output is bound to a grammar or JSON schema.
   *
   * @param args - The arguments llama-server is started with.
   * @returns `temp` when set to a number, and `strictJson`.
   */
  static specHints(args: readonly string[]): { temp?: number; strictJson: boolean } {
    const at = args.indexOf("--temp");
    const temp = at >= 0 ? Number(args[at + 1]) : NaN;
    const strictJson = args.some((a) => ["--json-schema", "-j", "--json-schema-file", "-jf", "--grammar", "--grammar-file"].includes(a));
    return { ...(Number.isFinite(temp) ? { temp } : {}), strictJson };
  }

  /**
   * The arguments that give the engine one slot for each agent kind (main chat, helper, other: the router's tiny
   * prompt, a helper's long one) so none pushes another's cached prompt out, and `id_slot` pinning (llamaCppFields)
   * can work. The slots share ONE context pool (`--kv-unified`): with a split pool the total context would have to
   * triple, but a shared one costs no more memory than the one slot did, and one chat may still use all of it.
   * Nothing is added when the setting is off, the build lacks `--kv-unified`, or the arguments already set the
   * slot count (chats at once, or the user's own `-np`): those own the slots.
   *
   * @param args - The full argument list the server will get.
   * @param build - The build number (0 when unknown).
   * @param on - The setting.
   * @returns The arguments to add (none when nothing applies).
   */
  static kindSlotArgs(args: readonly string[], build: number, on: boolean): string[] {
    if (!on || build < KV_UNIFIED_BUILD) return [];
    if (args.some((a) => a === "-np" || a === "--parallel" || a === "--kv-unified" || a === "-kvu" || a === "--no-kv-unified")) return [];
    return ["-np", String(KIND_SLOTS), "--kv-unified"];
  }

  /**
   * Turns the fixed slot per agent kind on or off; takes effect at the next load.
   *
   * @param on - True for on; undefined for the default (off).
   */
  setKindSlots(on: boolean | undefined): void {
    if (on === undefined) delete this.opts.kindSlots;
    else this.opts.kindSlots = on;
  }

  /**
   * Turns the host-RAM prompt cache on or off ("Keep chats' prompts in RAM"); takes effect at the next load.
   *
   * @param on - False to turn it off; undefined for the default (on, 20 GB when the computer has 64 GB or more).
   */
  setRamCache(on: boolean | undefined): void {
    if (on === undefined) delete this.opts.ramCache;
    else this.opts.ramCache = on;
  }

  /**
   * Turns lookup decoding on or off ("Speed up with lookup decoding"); takes effect at the next load.
   *
   * @param on - False to turn it off; undefined for the default (on).
   */
  setLookup(on: boolean | undefined): void {
    if (on === undefined) delete this.opts.lookup;
    else this.opts.lookup = on;
  }

  /**
   * `--spec-type draft-mtp` for a model file that has an MTP head, on builds that have it (b12000+), unless the
   * config sets its own speculative decoding.
   *
   * @param modelPath - The model file.
   * @param args - Arguments from the config.
   * @param version - The build tag.
   * @param draft - Tokens guessed ahead (`--spec-draft-n-max`); 0 turns it off.
   * @returns Arguments to add.
   */
  static async mtpArgs(modelPath: string, args: readonly string[] = [], version?: string, draft?: number): Promise<string[]> {
    const build = Number(/^b(\d+)$/.exec(version ?? "")?.[1] ?? 0);
    if (build < 12000 || args.some((a) => a.startsWith("--spec") || a === "-md" || a === "--model-draft")) return [];
    if (draft === 0 || !((await mtpLayers(modelPath)) > 0)) return [];
    // How many tokens it guesses ahead: fewer guesses are checked faster and use less memory (2 was fastest on a
    // 24 GB card at Q4 in a published test; see docs/RESEARCH_LOG.md).
    // Unset: 2. On the PC (Qwen3.8-27B Q4, 24 GB, two chats at once) it wrote as fast as llama.cpp's own number
    // (62-69 tok/s) and left each chat 49K tokens instead of 45.5K.
    return ["--spec-type", "draft-mtp", "--spec-draft-n-max", String(draft ?? 2)];
  }

  /** Multi-token prediction's guesses ahead (undefined: 2; 0: off). */
  setMtpDraft(n: number | undefined): void {
    if (n === undefined) delete this.opts.mtpDraft;
    else this.opts.mtpDraft = Math.min(16, Math.max(0, Math.round(n)));
  }

  /**
   * How much graphics memory fitting leaves free (MiB): room for a game or the Unreal/Unity editor on the same card.
   *
   * @param mib - The margin; undefined for the default (2 GB).
   */
  setFitTarget(mib: number | undefined): void {
    if (mib === undefined) delete this.opts.fitTargetMiB;
    else this.opts.fitTargetMiB = Math.min(16384, Math.max(512, Math.round(mib)));
  }

  /**
   * The small draft model for speculative decoding (`engines.draftModel`), used from the next load.
   *
   * @param path - The model file; undefined turns it off.
   */
  setDraftModel(path: string | undefined): void {
    if (path === undefined) delete this.opts.draftModel;
    else this.opts.draftModel = path;
  }

  /**
   * Turns the automatic context memory step-down on or off (`engines.kvAuto`; unset: on).
   *
   * @param on - False keeps the fixed type.
   */
  setKvAuto(on: boolean | undefined): void {
    if (on === undefined) delete this.opts.kvAuto;
    else this.opts.kvAuto = on;
  }

  /**
   * Chooses the context memory type for a launch. The default 8 bits is kept whenever the requested context fits
   * the memory budget (so nothing changes then); it steps down to 4 bits only when it would not fit. An explicit
   * type setting, the user's own cache-type arguments, or `kvAuto: false` always win.
   *
   * @param input - Arguments, settings and the machine's numbers (GB).
   * @returns The type to pass on (undefined: use the default path) and the reason text, when it changed.
   */
  static kvAutoChoice(input: { userArgs: readonly string[]; kvType?: "f16" | "q8_0" | "q4_0"; kvAuto?: boolean; budgetGb: number; weightsGb: number; parallel: number; fits: boolean }): { kvType?: "q4_0"; extraArgs: string[]; why?: string } {
    const none = { extraArgs: [] as string[] };
    if (input.kvAuto === false || input.kvType !== undefined) return none;
    if (input.userArgs.some((a) => a.startsWith("--cache-type") || a === "-ctk" || a === "-ctv")) return none;
    const i = input.userArgs.findIndex((a) => a === "-c" || a === "--ctx-size");
    const own = Number(input.userArgs[i + 1]);
    const par = Math.max(1, input.parallel);
    const contextTokens = i >= 0 && Number.isFinite(own) && own > 0 ? own : input.fits ? 32768 * par : 32768 + 16384 * (par - 1);
    if (!(input.budgetGb > 0) || !(input.weightsGb > 0)) return none;
    const profile = chooseKvProfile({ budgetGb: input.budgetGb, weightsGb: input.weightsGb, contextTokens });
    if (!profile.lowered) return none;
    const hasFa = input.userArgs.some((a) => a === "-fa" || a === "--flash-attn");
    return { kvType: "q4_0", extraArgs: hasFa ? [] : ["-fa", "1"], why: profile.why.en };
  }

  /**
   * The context memory's type: 8 bits (default: twice the context in the same memory) or 16 bits (faster on some
   * cards). Chosen by calibration (calibrate.ts) or by the user.
   *
   * @param t - "q8_0", "f16", or undefined for the default.
   */
  setKvType(t: "f16" | "q8_0" | "q4_0" | undefined): void {
    if (t === undefined) delete this.opts.kvType;
    else this.opts.kvType = t;
  }

  /**
   * Measures a model with llama-bench: reading 512 and writing 64 tokens, twice each, at the given depths, with
   * flash attention and the context memory type given. The chat model should be unloaded first (the whole card).
   *
   * @param modelPath - The GGUF file.
   * @param kv - Context memory type.
   * @param depths - Tokens already in the context.
   * @param signal - Stops it.
   * @returns llama-bench's JSON output.
   */
  async bench(modelPath: string, kv: "f16" | "q8_0", depths: number[], signal?: AbortSignal): Promise<string> {
    return this.benchRaw(["-m", modelPath, "-p", "512", "-n", "64", "-r", "2", "-fa", "1", "-ctk", kv, "-ctv", kv, "-d", depths.join(","), "-o", "json"], signal);
  }

  /**
   * The text of `llama-server --help` (cached per binary), for the presets that must only use flags this build has
   * (speculative decoding, kv-draft-presets.ts). It starts the program with `--help` only: no model is loaded.
   * Empty when the engine is not installed or the program fails. Only a non-empty answer is cached, so a failed
   * run is tried again on the next call; calls that arrive while a run is going share it.
   */
  async serverHelp(): Promise<string> {
    const binary = this.opts.binaryPath;
    if (!binary || !existsSync(binary)) return "";
    if (this.helpCache?.binary === binary) return this.helpCache.text;
    if (this.helpRun?.binary === binary) return this.helpRun.promise;
    const promise = LlamaEngine.program(binary, ["--help"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).then((p) => new Promise<string>((resolve) => {
      let out = "";
      const add = (d: Buffer) => (out = (out + d.toString()).slice(0, 400_000));
      p.stdout!.on("data", add);
      p.stderr!.on("data", add);
      const timer = setTimeout(() => p.kill(), 15_000);
      p.once("error", () => (clearTimeout(timer), resolve("")));
      p.once("close", () => (clearTimeout(timer), resolve(out)));
    })).catch(() => "").then((text) => {
      if (text) this.helpCache = { binary, text };
      if (this.helpRun?.promise === promise) this.helpRun = undefined;
      return text;
    });
    this.helpRun = { binary, promise };
    return promise;
  }
  private helpCache: { binary: string; text: string } | undefined;
  private helpRun: { binary: string; promise: Promise<string> } | undefined;

  /**
   * Runs llama-bench (next to llama-server) with the given arguments and returns its standard output. Used by
   * `bench` and by the MoE sweep (moe-bench.ts). It starts a program only when called, and the callers (routes) call
   * it only on the user's click and behind the game gate.
   *
   * @param args - llama-bench arguments (the caller builds them; no user text goes in unchecked).
   * @param signal - Stops it.
   * @returns The standard output.
   */
  async benchRaw(args: string[], signal?: AbortSignal): Promise<string> {
    await LlamaEngine.notElsewhere();
    const binary = this.opts.binaryPath;
    if (!binary || !existsSync(binary)) throw new Error("The llama.cpp engine is not installed yet. Install it from the Models screen.");
    const tool = join(dirname(binary), basename(binary).replace(/llama-server/, "llama-bench"));
    if (!existsSync(tool)) throw new Error("This llama.cpp build has no llama-bench.");
    const p = await LlamaEngine.program(tool, args, { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    return await new Promise<string>((resolve, reject) => {
      let out = "";
      p.stdout!.on("data", (d: Buffer) => (out += d.toString()));
      const stop = () => p.kill();
      if (signal?.aborted) stop();
      else signal?.addEventListener("abort", stop, { once: true });
      const timer = setTimeout(stop, 15 * 60_000);
      p.once("error", (e) => (clearTimeout(timer), reject(e)));
      p.once("close", (code) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        if (signal?.aborted) reject(new Error("Stopped."));
        else if (code !== 0 && !out.includes("[")) reject(new Error(`llama-bench stopped (code ${code}); the setup may not fit in memory.`));
        else resolve(out);
      });
    });
  }

  /**
   * What llama.cpp will do with a model before loading it: runs llama-fit-params (same fitting as llama-server's
   * start, test allocations only) with the arguments this engine would use. See fit-preview.ts.
   *
   * @param modelPath - The GGUF file.
   * @returns The plan.
   * @throws Error when the engine or its fit tool is not installed, or the build has no fitting.
   */
  async fitPreview(modelPath: string): Promise<FitPlan> {
    await LlamaEngine.notElsewhere();
    const binary = this.opts.binaryPath;
    if (!binary || !existsSync(binary)) throw new Error("The llama.cpp engine is not installed yet. Install it from the Models screen.");
    if (!LlamaEngine.fits(this.opts.version)) throw new Error("This llama.cpp build cannot plan the memory ahead (update the engine).");
    const tool = join(dirname(binary), basename(binary).replace(/llama-server/, "llama-fit-params"));
    if (!existsSync(tool)) throw new Error("This llama.cpp build has no llama-fit-params.");
    // Not hybridArgs: llama-fit-params refuses --checkpoint-min-step (a server-only setting), which made the check
    // fail at once for every Qwen 3.5+ model (found on the PC with Qwen3.8-Flash-Next).
    // Debug level: b12110 writes each card's layers and memory only there (the lines are filtered below).
    const base = ["-m", modelPath, ...LlamaEngine.fitArgs(LlamaEngine.serverArgs(LlamaEngine.gpuArgs(this.argsFor(modelPath), this.opts.version), false, this.opts.parallel ?? 1, true, this.opts.fitTargetMiB, this.opts.kvType))];
    const t0 = Date.now();
    const keep = (l: string) => /n_layer|MiB used|fit params|failed to fit|error|unknown model architecture|failed to load/i.test(l);
    const first = await runQuiet(tool, ["-lv", "5", ...base], keep);
    const plan = parseFit(first.log, first.out, Date.now() - t0);
    // With the plan's own arguments, how much system memory it needs (the "Host" line of --fit-print): a MoE model's
    // experts there can need more than the computer has free, though the card is fine (DeepSeek on the PC, 2026-11-15).
    if (plan.ok && plan.args.length) {
      const printed = await runQuiet(tool, [...base, ...plan.args.map((a) => a.replace(/^"|"$/g, "")), "--fit-print", "on"], () => false).catch(() => undefined);
      const host = printed ? parseFitPrint(printed.out).hostMiB : undefined;
      if (host !== undefined) plan.hostMiB = host;
    }
    return plan;
  }

  /**
   * Whether a build fits the model to the free memory by itself (`--fit`, on by default since b7400).
   *
   * @param version - The build tag, e.g. `b12110`.
   */
  static fits(version?: string): boolean {
    return Number(/^b(\d+)$/.exec(version ?? "")?.[1] ?? 0) >= 7400;
  }

  /**
   * How long loading a model file may take.
   *
   * @param bytes - Size of the file.
   * @returns Milliseconds: at least 5 minutes.
   */
  static loadTimeout(bytes: number): number {
    // A big model read from a slow disk (or another app's folder on a hard drive) takes minutes: about 30 MB/s at worst.
    return Math.max(300_000, Math.round(bytes / (30 * 1024 ** 2)) * 1000);
  }

  /**
   * The arguments llama-server gets: the config's, plus `--jinja` (needed
   * for tool calling), slots for chats answered at the same time, and a
   * context that gives each of them room (32k for one, 16k more per extra
   * chat, kept at 8 bits) unless the config sets its own.
   *
   * @param extra - Arguments from the config.
   * @param withJinja - Whether to add `--jinja`.
   * @param parallel - Chats answered at once.
   * @param fits - Whether the build fits the model to memory by itself (see gpuArgs).
   * @param fitTargetMiB - Graphics memory to leave free when fitting (default 2 GB; see setFitTarget).
   * @param kvType - The context memory's type (default 8 bits; see setKvType).
   * @returns The full argument list besides model, host and port.
   */
  static serverArgs(extra: string[], withJinja = true, parallel = 1, fits = false, fitTargetMiB = 2048, kvType: "f16" | "q8_0" | "q4_0" = "q8_0"): string[] {
    const args = [...extra];
    if (withJinja && !args.includes("--jinja")) args.push("--jinja");
    const own = args.some((a) => a === "-np" || a === "--parallel");
    if (parallel > 1 && !own) args.push("-np", String(parallel));
    if (!args.some((a) => a === "-c" || a === "--ctx-size")) {
      // Builds that fit: no -c, so llama.cpp starts from the model's own context and shrinks it only as far as the
      // free memory needs, before it moves any layer off the GPU (common/fit.cpp: step 2, then step 3). Models whose
      // context costs little memory (Qwen3.6: attention in only 16 of 64 layers) then get 100K+ per chat on one card
      // instead of a fixed 24K. Each chat keeps at least 32K (--fit-ctx is per chat).
      if (fits) {
        args.push("--fit-ctx", "32768");
        // fit leaves 1 GB free by default; with the context grown to fill the card, Windows then moved memory to system
        // RAM at run time and the model wrote at half speed (found on the PC: 0.5 GB left, 18 instead of 40 tokens/s).
        // A target the config already sets is kept, still without -c.
        if (!args.some((a) => a === "-fitt" || a === "--fit-target")) args.push("--fit-target", String(fitTargetMiB));
      }
      // Older builds: room for coding agents (their instructions and tools alone are thousands of tokens): 32K, 16K more per extra chat.
      else args.push("-c", String(32768 + 16384 * (own ? 0 : parallel - 1)));
    }
    // The context's memory at 8 bits (half of the default 16), so the bigger context fits next to the model.
          if (!args.some((a) => a.startsWith("--cache-type") || a === "-ctk" || a === "-ctv")) args.push("--cache-type-k", kvType, "--cache-type-v", kvType);
          return args;
        }

        /**
         * Automatic launch profile for a model on this machine:
         * - Dense models on a 24 GB GPU: flash attention (`-fa 1`) and q8_0 KV cache so the whole model stays in VRAM.
         * - Large MoE models: CPU expert offloading via `planMoeOffload` (flags include `-fa 1`, q8_0 KV, batch and threads).
         * Nothing is added when the user already set the flag, or when the header cannot be read (the existing path still works).
         *
         * @param modelPath - The GGUF file.
         * @param args - Arguments assembled so far (to avoid duplicates).
         * @param machine - This machine's free memory and threads.
         * @returns Extra arguments to append (may be empty).
         */
        static async launchProfileArgs(modelPath: string, args: readonly string[], machine: MoeMachine): Promise<string[]> {
            const hasFlash = args.some((a) => a === "-fa" || a === "--flash-attn");
            const hasCacheType = args.some((a) => a.startsWith("--cache-type") || a === "-ctk" || a === "-ctv");
            try {
              const size = (await stat(modelPath)).size;
              const fh = await import("node:fs/promises").then((m) => m.open(modelPath, "r"));
              let header: GgufMoeHeader | undefined;
              try {
                const buf = Buffer.alloc(Math.min(4 << 20, size));
                const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
                const result = readGgufMoeHeader(buf.subarray(0, bytesRead), size);
                if (!result.ok) return [];
                header = result.header;
              } finally {
                await fh.close();
              }
              if (!header) return [];
              if (isMoeHeader(header)) {
                const plan = planMoeOffload(header, machine);
              // MoE plan already includes -fa, kv type, batch, threads and cpu-moe flags when applicable.
              return plan.flags.filter((f, i, arr) => {
                if ((f === "-fa" || f === "--flash-attn") && hasFlash) return false;
                if ((f === "--cache-type-k" || f === "--cache-type-v" || f === "-ctk" || f === "-ctv") && hasCacheType) return false;
                // Keep the value that follows a filtered flag only when the flag itself is kept.
                if (i > 0 && (arr[i - 1] === "-fa" || arr[i - 1] === "--flash-attn") && hasFlash) return false;
                if (i > 0 && (arr[i - 1] === "--cache-type-k" || arr[i - 1] === "--cache-type-v" || arr[i - 1] === "-ctk" || arr[i - 1] === "-ctv") && hasCacheType) return false;
                return true;
              });
            }
            // Dense model on a 24 GB-class GPU: flash attention + q8_0 KV so it all fits.
            if (machine.kind !== "cpu" && machine.kind !== "apple" && machine.vramGb >= 23 && machine.vramGb <= 25) {
              const extra: string[] = [];
              if (!hasFlash) extra.push("-fa", "1");
              if (!hasCacheType) extra.push("--cache-type-k", "q8_0", "--cache-type-v", "q8_0");
              return extra;
            }
          } catch {
            // Header unreadable: fall back to the existing argument path.
          }
          return [];
        }

        /**
         * The engine's arguments with this model's own load settings on top (Models → ⚙).
   *
   * @param modelPath - The model file.
   * @returns The arguments.
   */
  private argsFor(modelPath: string): string[] {
    return LlamaEngine.userArgs(this.opts.args, this.opts.modelArgs?.(modelPath) ?? [], this.opts.version);
  }

  /**
   * The engine's arguments, cleaned for this build (gpuArgs: the old "-ngl 99" default dropped on builds that fit by
   * themselves), with a model's own on top. Cleaned first: with a model's "-c" added, the old default no longer looked
   * like itself and stayed, which put a 38 GB model all on a 24 GB card (found on the PC with Qwen3-Coder-Next).
   *
   * @param engine - The engine's arguments (config).
   * @param model - The model's own (Models → ⚙).
   * @param version - The build tag.
   * @returns The arguments.
   */
  static userArgs(engine: readonly string[], model: readonly string[], version?: string): string[] {
    return withModelArgs(LlamaEngine.gpuArgs(engine, version), model);
  }

  /**
   * Starts llama-server with a model and waits until it answers.
   *
   * @param modelPath - Absolute path of a `.gguf` file.
   * @param why - Who asked and why. Required, so every load has a name in the log and in {@link EngineStatus.loadedFor}.
   * @param timeoutMs - How long loading may take (by default 5 minutes, more for big files: see loadTimeout).
   * @throws Error if no reason is given, the engine is not installed, or the server exits or does not become ready.
   */
  async load(modelPath: string, why: LoadReason, timeoutMs?: number): Promise<void> {
    // The engines on the card are kesherd's: the app starts none beside them. One on the processor only is the app's.
    if (LlamaEngine.elsewhere && !this.onProcessor(modelPath) && (await LlamaEngine.elsewhere())) throw new Error("The local models run in the new engine, so the app loads none itself.");
    if (!why?.kind) throw new Error(`A model load needs a reason (${basename(modelPath)}).`);
    this.opts.onLoad?.(modelPath);
    // Same model and settings: a load already under way is joined, a running server is kept (no unload/reload churn);
    // a different one waits for the first, so two servers never start at once (the old one is stopped by startOnce).
    const o = this.opts;
    const settings = [o.parallel, o.mtpDraft, o.lookup, o.ramCache, o.kindSlots, o.fitTargetMiB, o.kvType, o.kvAuto, o.draftModel];
    const key = `${modelPath}\0${JSON.stringify([this.argsFor(modelPath), settings])}`;
    const prev = this.loading;
    if (prev?.key === key) return prev.done;
    const done = (async () => {
      if (prev) await prev.done.catch(() => undefined);
      if (this.proc && this.proc.exitCode === null && this.modelPath === modelPath && this.loadedKey === key) {
        LlamaEngine.perf(`llama-server reuse model=${basename(modelPath)} port=${this.opts.port}`);
        return;
      }
      await LlamaEngine.checkRules(modelPath, why);
      // Kept aside: the start stops the old server first, and a stop forgets why that one was loaded.
      this.nextWhy = { ...why, at: why.at ?? Date.now() };
      console.info(`model load: ${basename(modelPath)} in ${this.opts.label ?? "KesherAI"}, reason ${why.kind}${why.by ? ` (${why.by})` : ""}`);
      await this.loadNow(modelPath, timeoutMs);
      this.loadedFor = this.nextWhy;
      this.loadedKey = key;
    })();
    const entry = { key, done };
    this.loading = entry;
    try {
      await done;
    } finally {
      if (this.loading === entry) this.loading = undefined;
    }
  }

  /** Set while the settings give the local models to kesherd: resolves to whether it runs them. */
  static elsewhere?: (() => Promise<boolean>) | undefined;

  /**
   * The load rules (the day window, a running game), before any load, the app's or kesherd's.
   *
   * @param modelPath - The model asked for.
   * @param why - Who asked.
   * @returns What the rules were judged by.
   * @throws LoadRefusedError when it may not load now.
   */
  static async checkRules(modelPath: string, why: LoadReason): Promise<LoadContext | undefined> {
    const ctx = await LlamaEngine.loadContext?.();
    const verdict = ctx ? loadAllowed(why, LlamaEngine.clock(), ctx) : undefined;
    if (verdict && !verdict.ok) {
      const text = refusalText(basename(modelPath), why, verdict.why);
      LlamaEngine.lastRefusal = { at: Date.now(), text };
      console.info(text);
      throw new LoadRefusedError(text, verdict.why);
    }
    return ctx;
  }

  /** llama.cpp's other programs (measuring, memory plans) put a model on the card too: none beside kesherd's engines. */
  private static async notElsewhere(): Promise<void> {
    if (LlamaEngine.elsewhere && (await LlamaEngine.elsewhere())) throw new Error("The local models run in the new engine, so the app measures none itself.");
  }

  /** Whether the arguments keep every layer off the graphics card, and nothing else of the load goes on it. */
  private onProcessor(modelPath: string): boolean {
    const args = this.argsFor(modelPath);
    const at = args.findLastIndex((a) => a === "-ngl" || a === "--n-gpu-layers" || a === "--gpu-layers");
    // A draft model, a tensor placement or a vision file has a place of its own.
    const beside = args.some((a) => ["-md", "--model-draft", "-ot", "--override-tensor"].includes(a)) || (args.includes("--mmproj") && !args.includes("--no-mmproj-offload"));
    return at >= 0 && args[at + 1] === "0" && !beside && !this.opts.draftModel;
  }

  /** Why the load in progress was asked for; becomes {@link loadedFor} once the old server is stopped. */
  private nextWhy?: LoadReason;
  /** The load in progress (see {@link load}). */
  private loading?: { key: string; done: Promise<void> };
  /** The model and settings of the server that runs now. */
  private loadedKey?: string;
  /** How many servers this app started (the `[perf]` line shows it, so a restart loop is visible). */
  private static starts = 0;

  /**
   * Writes one `[perf]` line to main.log (a counter for engine starts).
   *
   * @param line - The text after the tag.
   */
  static perf(line: string): void {
    console.info(`[perf] ${line}`);
  }

  private async loadNow(modelPath: string, timeoutMs?: number): Promise<void> {
    timeoutMs ??= LlamaEngine.loadTimeout((await stat(modelPath).catch(() => undefined))?.size ?? 0);
    const binary = this.opts.binaryPath;
    const userArgs = this.argsFor(modelPath);
    if (!binary || !existsSync(binary)) throw new Error("The llama.cpp engine is not installed yet. Install it from the Models screen.");
    const plan = userChoseGpus(userArgs) ? undefined : await this.opts.gpuPlan?.(modelPath).catch(() => undefined);
    this.gpuSummary = plan?.summary ?? "";
    this.kvAutoWhy = "";
    const gpuArgs = plan?.args ?? [];
          // Automatic launch profile: FlashAttention + q8_0 KV for dense 24 GB models, CPU expert offload for large MoEs.
          // Computed once per load; failures fall back to the existing argument path (header unreadable, etc.).
          let profileArgs: string[] = [];
          let kvEff = this.opts.kvType;
          let kvExtra: string[] = [];
          try {
            const hw = await detectHardwareCached();
            const gb = hw.gpus.length && !hw.unifiedMemory ? hw.gpus[0]!.vramFree / 1024 ** 3 : hw.ramFree / 1024 ** 3;
            const kv = LlamaEngine.kvAutoChoice({ userArgs, ...(this.opts.kvType ? { kvType: this.opts.kvType } : {}), ...(this.opts.kvAuto !== undefined ? { kvAuto: this.opts.kvAuto } : {}), budgetGb: gb, weightsGb: (await stat(modelPath)).size / 1024 ** 3, parallel: this.opts.parallel ?? 1, fits: LlamaEngine.fits(this.opts.version) });
            if (kv.kvType) {
              kvEff = kv.kvType;
              kvExtra = kv.extraArgs;
              this.kvAutoWhy = kv.why ?? "";
              if (kv.why) this.gpuSummary = [this.gpuSummary, kv.why].filter(Boolean).join(" ");
              LlamaEngine.perf(`kv-auto: ${kv.why ?? ""}`);
            }
            const machine: MoeMachine = {
              kind: hw.unifiedMemory ? "apple" : !hw.gpus.length ? "cpu" : hw.gpus[0]!.vendor === "nvidia" ? "nvidia" : "amd",
              vramGb: hw.gpus.length ? Math.round((hw.gpus[0]!.vramFree / 1024 ** 3) * 10) / 10 : 0,
              ramGb: Math.round((hw.ramFree / 1024 ** 3) * 10) / 10,
              cpuThreads: Math.max(1, availableParallelism()),
            };
            const baseArgs = LlamaEngine.serverArgs(LlamaEngine.gpuArgs(userArgs, this.opts.version), true, 1, LlamaEngine.fits(this.opts.version), this.opts.fitTargetMiB, kvEff);
            profileArgs = await LlamaEngine.launchProfileArgs(modelPath, [...baseArgs, ...gpuArgs], machine);
          } catch {
            // Hardware detection or header read failed: continue without profile args.
          }
          await this.track("loading", `Loading ${basename(modelPath)}…${plan?.summary ? ` ${plan.summary}.` : ""}`, async () => {
      const parallel = this.opts.parallel ?? 1;
      let failure: unknown;
      // Multi-token prediction: a model that carries its own MTP head (Qwen3.5–3.8 GGUFs with NextN tensors) guesses
      // a few tokens ahead and the main model checks them, so it writes faster. Only on builds that have it, and
      // dropped again if the server will not start with it.
      let mtp = await LlamaEngine.mtpArgs(modelPath, userArgs, this.opts.version, this.opts.mtpDraft);
      // Several chats at once need more memory for their context; if that does not fit, one at a time may.
      for (const p of parallel > 1 ? [parallel, 1] : [1]) {
        try {
          await this.start(binary, modelPath, [...LlamaEngine.serverArgs(LlamaEngine.gpuArgs(userArgs, this.opts.version), true, p, LlamaEngine.fits(this.opts.version), this.opts.fitTargetMiB, kvEff), ...kvExtra, ...gpuArgs, ...LlamaEngine.samplingArgs(modelPath, userArgs), ...LlamaEngine.hybridArgs(modelPath, userArgs, this.opts.version), ...mtp, ...profileArgs], timeoutMs, plan?.env);
          this.runningParallel = p;
          return;
        } catch (err) {
          failure = err;
          if (mtp.length) {
            mtp = [];
            try {
              await this.start(binary, modelPath, [...LlamaEngine.serverArgs(LlamaEngine.gpuArgs(userArgs, this.opts.version), true, p, LlamaEngine.fits(this.opts.version)), ...gpuArgs, ...LlamaEngine.samplingArgs(modelPath, userArgs), ...LlamaEngine.hybridArgs(modelPath, userArgs, this.opts.version), ...profileArgs], timeoutMs, plan?.env);
              this.log.push("KesherAI: started without multi-token prediction (the engine refused it).");
              this.runningParallel = p;
              return;
            } catch (err3) {
              failure = err3;
            }
          }
          // Builds that predate --jinja (or where it became the default and the flag was removed) reject it.
          if (!/jinja/i.test(this.log.join("\n"))) continue;
          try {
            await this.start(binary, modelPath, [...LlamaEngine.serverArgs(LlamaEngine.gpuArgs(userArgs, this.opts.version), false, p, LlamaEngine.fits(this.opts.version)), ...gpuArgs, ...LlamaEngine.samplingArgs(modelPath, userArgs), ...LlamaEngine.hybridArgs(modelPath, userArgs, this.opts.version), ...profileArgs], timeoutMs, plan?.env);
            this.runningParallel = p;
            return;
          } catch (err2) {
            failure = err2;
          }
        }
      }
      throw failure;
    });
    await this.restoreParked(modelPath);
  }

  /** A slot saved to disk before the server was stopped for a VRAM-heavy job (see {@link parkSlot}). */
  private parked: Array<{ modelPath: string; slot: number; file: string }> = [];

  /**
   * The folder llama-server saves slots to (`--slot-save-path`), added unless the user's arguments set one.
   *
   * @param args - The arguments so far.
   * @param dir - The engines folder.
   * @returns The arguments with the slot folder.
   */
  static slotSaveArgs(args: string[], dir: string): string[] {
    return args.includes("--slot-save-path") ? args : [...args, "--slot-save-path", join(dir, "slots")];
  }

  /** One slot call on the running server: save or restore a slot's cached prompt (its KV cache) to or from a file. */
  private async slotAction(slot: number, action: "save" | "restore", file: string): Promise<boolean> {
    const res = await fetch(`http://127.0.0.1:${this.opts.port}/slots/${slot}?action=${action}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({ filename: file }),
      signal: AbortSignal.timeout(60_000),
    }).catch(() => undefined);
    return !!res?.ok;
  }

  /**
   * Saves a slot's cached prompt to disk before the server is stopped for a VRAM-heavy job (a big ComfyUI flow), so
   * the next load of the same model restores it and the chat does not read its whole conversation again.
   *
   * @param slot - The slot (0: the main chat's).
   * @returns Whether it was saved.
   */
  async parkSlot(slot = 0): Promise<boolean> {
    const modelPath = this.modelPath;
    if (!modelPath || !this.proc || this.proc.exitCode !== null || slot >= Math.max(1, this.startedSlots)) return false;
    const file = `kesher-slot-${slot}.bin`;
    const ok = await this.slotAction(slot, "save", file);
    this.parked = [...this.parked.filter((p) => p.slot !== slot), ...(ok ? [{ modelPath, slot, file }] : [])];
    if (ok) this.log.push(`KesherAI: saved slot ${slot}'s cache to disk before freeing the graphics card.`);
    return ok;
  }

  /**
   * Saves every slot the server has (the main chat's, and with a fixed slot per agent kind also the helper's and
   * the other's) before the server is stopped for a VRAM-heavy job; each is put back by the next load.
   *
   * @returns How many slots were saved.
   */
  async parkAllSlots(): Promise<number> {
    const n = Math.min(this.startedSlots, KIND_SLOTS);
    let saved = 0;
    for (let slot = 0; slot < Math.max(1, n); slot++) if (await this.parkSlot(slot)) saved++;
    return saved;
  }

  /** After a load: puts the parked slots back when the same model was loaded again (a different model drops them). */
  private async restoreParked(modelPath: string): Promise<void> {
    const all = this.parked;
    this.parked = [];
    for (const p of all) {
      if (p.modelPath !== modelPath || p.slot >= Math.max(1, this.startedSlots)) continue;
      if (await this.slotAction(p.slot, "restore", p.file)) this.log.push(`KesherAI: restored slot ${p.slot}'s cache (the chat goes on without reading it again).`);
    }
  }

  /** How the cards are used for the loaded model, e.g. "Split across … ; … leads". */
  gpuSummary = "";
  /** The reason of the last automatic context memory step-down (empty: none). */
  kvAutoWhy = "";

  private async start(binary: string, modelPath: string, args: string[], timeoutMs: number, env?: Record<string, string>): Promise<void> {
    await this.startOnce(binary, modelPath, args, timeoutMs, env, true);
  }

  /**
   * One start; with `speed`, the speed features of {@link speedArgs} are added, and if the server refuses to start
   * and its log blames one of those flags, it starts again without them (an odd build must still work).
   */
  private async startOnce(binary: string, modelPath: string, args: string[], timeoutMs: number, env: Record<string, string> | undefined, speed: boolean): Promise<void> {
    await this.stop();
    this.loadedFor = this.nextWhy;
    // A fresh log for this load, keeping the line that says who asked for it (see note()).
    const why = this.log.filter((l) => l.startsWith("KesherAI: loading ")).slice(-1);
    this.log.length = 0;
    this.log.push(...why);
    // Another app (another llama-server, a dev server…) may already hold the port: then the health check talks to it and
    // the load never finishes. Move to a free port and say so.
    if (await portTaken(this.opts.port)) {
      const before = this.opts.port;
      this.opts.port = await freePort();
      this.log.push(`KesherAI: port ${before} is used by another app, so the engine uses port ${this.opts.port}.`);
    }
    const alias = basename(modelPath).replace(/\.gguf$/i, "");
    // Slots can be saved to disk and restored (parkSlot): the chat's cache survives a stop for a heavy ComfyUI job.
    args = LlamaEngine.slotSaveArgs(args, this.opts.dir);
    await mkdir(join(this.opts.dir, "slots"), { recursive: true }).catch(() => undefined);
    // A vision file beside the model (mmproj-*.gguf, as the model's repository ships it): the model sees pictures.
    if (!args.includes("--mmproj") && !args.includes("--no-mmproj")) {
      const mmproj = await findMmproj(modelPath);
      if (mmproj) {
        args = [...args, "--mmproj", mmproj];
        this.log.push(`KesherAI: ${basename(mmproj)} lets this model see pictures.`);
      }
    }
    const vision = args.includes("--mmproj");
    const fast = speed ? LlamaEngine.speedArgs(args, this.opts.version, { ...(this.opts.lookup !== undefined ? { lookup: this.opts.lookup } : {}), ...(this.opts.kindSlots !== undefined ? { kindSlots: this.opts.kindSlots } : {}), ...(this.opts.ramCache !== undefined ? { ramCache: this.opts.ramCache } : {}), ...(this.opts.draftModel !== undefined && this.opts.draftModel !== modelPath && existsSync(this.opts.draftModel) ? { draftModel: this.opts.draftModel } : {}), vision, ...LlamaEngine.specHints(args) }) : { args: [], features: [] };
    if (fast.features.length) this.log.push(`KesherAI: speed features on: ${fast.features.join(", ")}.`);
    const plain = args;
    args = [...args, ...fast.args];
    LlamaEngine.perf(`llama-server start reason=${this.loadedFor?.kind ?? "unspecified"}${speed ? "" : " (retry without speed features)"} model=${alias} port=${this.opts.port} n=${++LlamaEngine.starts}`);
    const stops = this.stops;
    const proc = await LlamaEngine.program(binary, ["-m", modelPath, "--host", "127.0.0.1", "--port", String(this.opts.port), "--alias", alias, ...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true }, { ...(env ?? {}), LLAMA_API_KEY: this.apiKey });
    // A stop that came while kesherd was starting it.
    if (stops !== this.stops) {
      proc.kill();
      throw new Error("Stopped while the engine was starting.");
    }
    this.proc = proc;
    if (proc.pid) {
      const pid = proc.pid;
      LlamaEngine.running.set(pid, { label: this.opts.label ?? "KesherAI", model: alias, at: Date.now(), ...(this.loadedFor ? { why: this.loadedFor } : {}) });
      proc.once("exit", () => LlamaEngine.running.delete(pid));
    }
    this.startedSlots = LlamaEngine.slotsIn(args);
    this.modelPath = modelPath;
    this.promptTps = undefined;
    this.slotTokens = undefined;
    this.argSlotTokens = LlamaEngine.slotFromArgs(args);
    let fromSlotLine = false;
    // A line can arrive in two pieces: the unfinished end waits for the next piece (per stream).
    const carry = { out: "", err: "" };
    const onData = (which: "out" | "err") => (buf: Buffer) => {
      const parts = (carry[which] + buf.toString()).split(/\r?\n/);
      carry[which] = (parts.pop() ?? "").slice(-4000);
      const lines = parts.filter(Boolean);
      for (const l of lines) {
        this.promptTps = LlamaEngine.promptSpeed(l) ?? this.promptTps;
        const slot = LlamaEngine.slotFromLog(l);
        if (slot && (slot.slot || (!fromSlotLine && this.slotTokens === undefined))) {
          this.slotTokens = slot.tokens;
          fromSlotLine ||= slot.slot;
        }
      }
      this.log.push(...lines);
      if (this.log.length > 300) this.log.splice(0, this.log.length - 300);
    };
    proc.stdout?.on("data", onData("out"));
    proc.stderr?.on("data", onData("err"));
    // Say when it ends, and why if KesherAI ended it (the status shows the log): a silent stop looked like a crash.
    proc.once("exit", (code, signal) => this.log.push(`KesherAI: llama-server ended (${signal ? `stopped: ${this.stopReason ?? signal}` : `exit code ${code}`}).`));
    const spawnError = new Promise<never>((_, reject) => proc.once("error", reject));

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        this.proc = undefined;
        this.modelPath = undefined;
        if (fast.args.length && /cache-reuse|cache-ram|cache-idle|spec-type|spec-draft|ngram|invalid argument|unknown argument/i.test(this.log.slice(-8).join("\n"))) {
          this.log.push("KesherAI: the engine refused a speed feature, starting without them.");
          return this.startOnce(binary, modelPath, plain, timeoutMs, env, false);
        }
        throw new Error(`llama-server stopped (code ${proc.exitCode}): ${this.log.slice(-4).join(" | ")}`);
      }
      const ok = await Promise.race([
        fetch(`http://127.0.0.1:${this.opts.port}/health`).then((r) => r.ok).catch(() => false),
        spawnError,
      ]);
      if (ok) {
        if (!fromSlotLine) await this.readSlotProps();
        return;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    const last = this.log.slice(-2).join(" | ");
    await this.stop();
    throw new Error(`llama-server did not become ready in ${Math.round(timeoutMs / 60_000)} minutes${last ? `; it last said: ${last}` : ""}`);
  }

  /**
   * Asks the running server for its slot size (`/props`: default_generation_settings.n_ctx) when its log did not say
   * it. Errors leave the earlier value.
   */
  private async readSlotProps(): Promise<void> {
    const props = await fetch(`http://127.0.0.1:${this.opts.port}/props`, { headers: { authorization: `Bearer ${this.apiKey}` }, signal: AbortSignal.timeout(3000) })
      .then((r) => (r.ok ? (r.json() as Promise<{ default_generation_settings?: { n_ctx?: number } }>) : undefined))
      .catch(() => undefined);
    const n = props?.default_generation_settings?.n_ctx;
    if (typeof n === "number" && n > 0) this.slotTokens = n;
  }

  /** How many times a stop was asked. */
  private stops = 0;

  /** Why the server was last stopped (shown in its log). */
  private stopReason?: string;

  /**
   * Stops the server if it runs.
   *
   * @param reason - Why, for the log (e.g. "unused for 20 minutes").
   */
  async stop(reason?: string): Promise<void> {
    this.stops++;
    this.stopReason = reason;
    const proc = this.proc;
    this.proc = undefined;
    this.modelPath = undefined;
    this.loadedFor = undefined;
    this.loadedKey = undefined;
    if (!proc || proc.exitCode !== null) return;
    proc.kill();
    await new Promise((r) => {
      const t = setTimeout(() => {
        proc.kill("SIGKILL");
        r(undefined);
      }, 5000);
      proc.once("exit", () => {
        clearTimeout(t);
        r(undefined);
      });
    });
  }
}

/**
 * Whether something on this computer already uses a port: it answers there,
 * or the port cannot be taken.
 *
 * @param port - Port on 127.0.0.1.
 * @returns True if taken.
 */
export async function portTaken(port: number): Promise<boolean> {
  const answers = await new Promise<boolean>((done) => {
    const c = createConnection({ host: "127.0.0.1", port });
    c.setTimeout(800);
    c.once("connect", () => (c.destroy(), done(true)));
    c.once("timeout", () => (c.destroy(), done(false)));
    c.once("error", () => done(false));
  });
  if (answers) return true;
  return new Promise<boolean>((done) => {
    const srv = createServer();
    srv.once("error", () => done(true));
    srv.listen({ host: "127.0.0.1", port, exclusive: true }, () => srv.close(() => done(false)));
  });
}

/** @returns A port nothing on 127.0.0.1 uses right now. */
export function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const srv = createServer();
    srv.once("error", fail);
    srv.listen({ host: "127.0.0.1", port: 0 }, () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => done(port));
    });
  });
}

/**
 * The vision file for a model, when its folder has one (mmproj-*.gguf, next to the model as Hugging Face repositories
 * ship it). Several: the one named like the model first, then F16/BF16, then the smallest name.
 *
 * @param modelPath - The model's .gguf.
 * @returns The mmproj's path, or undefined.
 */
export async function findMmproj(modelPath: string): Promise<string | undefined> {
  const dir = dirname(modelPath);
  const all = (await readdir(dir).catch(() => [] as string[])).filter((f) => /mmproj.*\.gguf$/i.test(f));
  if (!all.length) return undefined;
  const stem = basename(modelPath).replace(/\.gguf$/i, "").replace(/[-_.](?:UD[-_])?(?:I?Q\d[\w]*|F16|BF16|F32)$/i, "").toLowerCase();
  const score = (f: string) => (stem && f.toLowerCase().includes(stem) ? 4 : 0) + (/bf16/i.test(f) ? 2 : /f16/i.test(f) ? 3 : 0);
  const best = [...all].sort((a, b) => score(b) - score(a) || a.length - b.length)[0]!;
  return join(dir, best);
}

/**
 * Runs a llama.cpp tool and keeps its printed output and the log lines asked for (its full log is long).
 *
 * @param tool - The program.
 * @param args - Its arguments.
 * @param keep - Which log lines to keep.
 * @returns stdout and the kept log; rejects when it cannot start.
 */
function runQuiet(tool: string, args: string[], keep: (line: string) => boolean): Promise<{ out: string; log: string }> {
  return LlamaEngine.program(tool, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).then((p) => new Promise((resolve, reject) => {
    let out = "";
    let log = "";
    let rest = "";
    p.stdout!.on("data", (d: Buffer) => (out += d.toString()).length > 100_000 && p.kill());
    p.stderr!.on("data", (d: Buffer) => {
      const lines = (rest + d.toString()).split("\n");
      rest = lines.pop() ?? "";
      for (const l of lines) if (keep(l)) log += `${l}\n`;
    });
    const timer = setTimeout(() => p.kill(), 120_000);
    p.once("error", (e) => (clearTimeout(timer), reject(e)));
    p.once("close", () => {
      clearTimeout(timer);
      resolve({ out, log: keep(rest) ? log + rest : log });
    });
  }));
}
