import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { totalmem } from "node:os";
import { join } from "node:path";
import { deviceProviderId, planWithChoice, SELF_NODE_ID, type ChoiceOutcome, type ChoiceRefusal, type ClusterNode, type RunChoice } from "@kesher/shared";

/**
 * Device capability profile and the laptop guard (CH-15, research c-20261122-06 §3-§4 and c-20261122-13 Part B):
 * each computer in "My devices" publishes its memory, graphics memory and power state, and heavy work (pictures,
 * video, music, 3D, chat models over 8B) is routed whole to the computer that can carry it. A laptop on battery,
 * or a computer without enough graphics memory, never runs heavy work itself; it sends it to the strong PC, or says
 * that none is online. No model sharding across devices (X-27: "route whole jobs").
 *
 * The parsers and the pick are pure, so they are tested without a battery; `readPower` reads the platform once a
 * minute at most (`/sys/class/power_supply` on Linux, `pmset` on macOS, one CIM query on Windows).
 */

/** Where the computer's power comes from now. */
export type PowerSource = "ac" | "battery";

/** What one computer can carry. Every field is optional except RAM, so an older KesherAI's entry still reads. */
export interface DeviceProfile {
  /** System memory (MB). */
  ramMb: number;
  /** The largest graphics card's memory (MB); undefined when none was found (CPU only, or not NVIDIA/AMD/Apple). */
  vramMb?: number;
  /** It has a battery (a laptop or a tablet). */
  battery?: boolean;
  /** On the wall or on battery now; undefined when it could not be read. */
  power?: PowerSource;
  /** A game is running on it (read when the profile is made, so up to a minute old for other computers). */
  game?: boolean;
}

/** What a job needs, as the router sees it. */
export interface JobNeed {
  kind: JobKind;
  /** The chat model's size in billions of parameters, when known. */
  modelB?: number;
  /** The graphics memory the job needs (MB), when known (e.g. a gate manifest's `vramMb`). */
  minVramMb?: number;
}

/** The kinds of work the router knows. */
export type JobKind = "chat" | "code" | "image" | "video" | "music" | "3d";

/** Every job kind (for checking input). */
export const JOB_KINDS: readonly JobKind[] = ["chat", "code", "image", "video", "music", "3d"];

/** Kinds that are always heavy (a diffusion or audio model on the graphics card). */
const HEAVY_KINDS = new Set<JobKind>(["image", "video", "music", "3d"]);
/** Chat models above this many billions of parameters are heavy (research c-13 §3.2: "no GGUF over 8B on the laptop"). */
export const HEAVY_MODEL_B = 8;
/** Graphics memory a heavy job needs when it does not say (MB): an SDXL-class picture model at q8. */
export const HEAVY_DEFAULT_VRAM_MB = 6144;

/** Why a job goes where it goes. `light`: not heavy; `fits`: this computer can carry it; the rest say why not here. */
export type TargetReason = "light" | "fits" | "battery" | "low-vram" | "game" | "pinned";

/** One computer the router may pick. */
export interface TargetCandidate {
  id: string;
  name: string;
  online: boolean;
  profile?: DeviceProfile;
}

/** The router's answer: run here, send to another computer, or nowhere fits now. */
export interface JobTarget {
  target: "here" | "peer" | "none";
  reason: TargetReason;
  heavy: boolean;
  /** The other computer (only for `peer`). */
  id?: string;
  name?: string;
  /** Set when the chat's own choice (`Conversation.runOn`) was refused: why. The pick above is then the automatic one. */
  refused?: ChoiceRefusal;
  /** The name of the computer the chat asked for when it was refused (undefined for "this computer"). */
  asked?: string;
}

/**
 * Whether a job is heavy: a picture/video/music/3D job, a chat model over {@link HEAVY_MODEL_B}B, or one that asks
 * for more than the default heavy graphics memory.
 *
 * @param j - The job.
 */
export function isHeavyJob(j: JobNeed): boolean {
  return HEAVY_KINDS.has(j.kind) || (j.modelB ?? 0) > HEAVY_MODEL_B || (j.minVramMb ?? 0) > HEAVY_DEFAULT_VRAM_MB;
}

/**
 * Why a computer cannot run a heavy job, or undefined when it can. On battery always says no (the laptop guard), and
 * a running game and graphics memory below what the job needs say no.
 *
 * @param p - The computer's profile (undefined: unknown, so no).
 * @param j - The job.
 */
export function heavyBlock(p: DeviceProfile | undefined, j: JobNeed): "battery" | "low-vram" | "game" | undefined {
  if (!p) return "low-vram";
  if (p.power === "battery") return "battery";
  if (p.game) return "game";
  const need = Math.max(j.minVramMb ?? 0, HEAVY_DEFAULT_VRAM_MB);
  return (p.vramMb ?? 0) >= need ? undefined : "low-vram";
}

/**
 * Where a job runs: light jobs here; heavy ones here when this computer can carry them, otherwise on the online
 * computer with the most graphics memory that can; `none` when no computer can now (the caller says so and offers a
 * small model or waiting, never runs it on the laptop anyway).
 *
 * @param job - The job.
 * @param here - This computer's profile.
 * @param others - The user's other computers.
 */
export function pickJobTarget(job: JobNeed, here: DeviceProfile, others: readonly TargetCandidate[]): JobTarget {
  const heavy = isHeavyJob(job);
  if (!heavy) return { target: "here", reason: "light", heavy };
  const block = heavyBlock(here, job);
  if (!block) return { target: "here", reason: "fits", heavy };
  const best = others
    .filter((o) => o.online && !heavyBlock(o.profile, job))
    .sort((a, b) => (b.profile?.vramMb ?? 0) - (a.profile?.vramMb ?? 0))[0];
  return best ? { target: "peer", reason: block, heavy, id: best.id, name: best.name } : { target: "none", reason: block, heavy };
}

/** The planner's node for one computer's profile (battery = light, game = busy; a memory figure the profile lacks is 0). */
function nodeOf(id: string, p: DeviceProfile | undefined, online: boolean): ClusterNode {
  return {
    id,
    online,
    freeVramGb: (p?.vramMb ?? 0) / 1024,
    freeRamGb: (p?.ramMb ?? 0) / 1024,
    ...(p?.power === "battery" ? { light: true } : {}),
    ...(p?.game ? { busy: true } : {}),
    link: id === SELF_NODE_ID ? "self" : "wifi",
  };
}

/**
 * Where a job runs when the chat has its own choice (`Conversation.runOn`, cluster-choice.ts `planWithChoice`). No
 * choice, or a light job: exactly {@link pickJobTarget}. A heavy job with a choice: the chosen computer when it is
 * online, not a laptop on battery, not running a game, and big enough; otherwise the choice is refused and the
 * automatic pick is returned with `refused` (and `asked`), so the caller says so and never falls back silently.
 * Pure: it reads profiles only and never starts a model.
 *
 * @param job - The job.
 * @param here - This computer's profile.
 * @param others - The user's other computers.
 * @param runOn - The chat's choice (`undefined` = auto).
 */
export function pickWithChoice(job: JobNeed, here: DeviceProfile, others: readonly TargetCandidate[], runOn?: RunChoice): JobTarget {
  const auto = pickJobTarget(job, here, others);
  if (!runOn || !auto.heavy) return auto;
  const asked = runOn === "here" ? undefined : others.find((o) => deviceProviderId(o.id) === runOn);
  const nodes = [nodeOf(SELF_NODE_ID, here, true), ...others.map((o) => nodeOf(o.id, o.profile, o.online))];
  let out: ChoiceOutcome = planWithChoice(nodes, { modelGb: (job.minVramMb ?? 0) / 1024, heavy: true }, runOn);
  // A computer that has not reported its hardware is not trusted with heavy work (as in the automatic pick).
  if (!out.refused && asked && !asked.profile) out = { placement: { kind: "none", why: "no-computer-online" }, choice: runOn, refused: "unknown-computer" };
  if (out.refused) return { ...auto, refused: out.refused, ...(asked ? { asked: asked.name } : {}) };
  const p = out.placement;
  if (p.kind !== "single") return auto;
  if (p.node === SELF_NODE_ID) return { target: "here", reason: "fits", heavy: true };
  const peer = others.find((o) => o.id === p.node);
  return peer ? { target: "peer", reason: "pinned", heavy: true, id: peer.id, name: peer.name } : auto;
}

/**
 * A profile from another computer's Drive entry, checked: numbers in range, unknown fields dropped. Undefined when it
 * is not a profile (an older KesherAI, or a broken file).
 *
 * @param x - What the entry holds.
 */
export function cleanProfile(x: unknown): DeviceProfile | undefined {
  if (!x || typeof x !== "object") return undefined;
  const o = x as Record<string, unknown>;
  const mb = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 && v < 16 * 1024 * 1024 ? Math.round(v) : undefined);
  const ramMb = mb(o.ramMb);
  if (ramMb === undefined) return undefined;
  const vramMb = mb(o.vramMb);
  return {
    ramMb,
    ...(vramMb !== undefined ? { vramMb } : {}),
    ...(typeof o.battery === "boolean" ? { battery: o.battery } : {}),
    ...(o.power === "ac" || o.power === "battery" ? { power: o.power } : {}),
    ...(o.game === true ? { game: true } : {}),
  };
}

/** What the power reading found: whether there is a battery and where power comes from now. */
export interface PowerReading {
  battery: boolean;
  power?: PowerSource;
}

/**
 * Linux: reads `/sys/class/power_supply/<name>/{type,online,status}` entries. A `Battery` entry means a laptop; an
 * online `Mains`/`USB` supply means the wall, otherwise a discharging battery means battery.
 *
 * @param supplies - Each supply's `type`, `online` and `status` files (trimmed; missing as undefined).
 */
export function parseLinuxPower(supplies: ReadonlyArray<{ type?: string; online?: string; status?: string }>): PowerReading {
  const bats = supplies.filter((s) => s.type === "Battery");
  if (!bats.length) return { battery: false, power: "ac" };
  const wall = supplies.some((s) => (s.type === "Mains" || s.type === "USB" || s.type === "USB_PD") && s.online === "1");
  if (wall) return { battery: true, power: "ac" };
  if (bats.some((b) => b.status === "Discharging")) return { battery: true, power: "battery" };
  return { battery: true, ...(bats.some((b) => b.status === "Charging" || b.status === "Full") ? { power: "ac" as const } : {}) };
}

/**
 * macOS: `pmset -g batt` says "Now drawing from 'AC Power'" or "'Battery Power'", and lists "-InternalBattery-0"
 * on a laptop.
 *
 * @param text - The command's output.
 */
export function parsePmset(text: string): PowerReading {
  const battery = /InternalBattery/i.test(text);
  const power: PowerSource | undefined = /'Battery Power'/i.test(text) ? "battery" : /'AC Power'/i.test(text) ? "ac" : undefined;
  return { battery, ...(power ? { power } : battery ? {} : { power: "ac" as const }) };
}

/**
 * Windows: `Win32_Battery.BatteryStatus` (1 discharging, 2 on AC, 3-9 charging or full on AC, 10-11 partly charged).
 * Empty output means no battery (a desktop).
 *
 * @param text - The number(s) the query printed, one per battery.
 */
export function parseWinBattery(text: string): PowerReading {
  const codes = text.split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (!codes.length) return { battery: false, power: "ac" };
  if (codes.includes(1)) return { battery: true, power: "battery" };
  return { battery: true, power: "ac" };
}

const run = (cmd: string, args: string[]) =>
  new Promise<string>((resolve, reject) => execFile(cmd, args, { timeout: 5000, windowsHide: true }, (e, out) => (e ? reject(e) : resolve(String(out)))));

let windowsPower: (() => Promise<PowerReading | undefined>) | undefined;

/**
 * A cheaper reading of Windows' power state, tried before PowerShell (kesherd-sensors.ts).
 *
 * @param source - Resolves undefined when it has none; no argument: only PowerShell.
 */
export function setWindowsPowerSource(source?: () => Promise<PowerReading | undefined>): void {
  windowsPower = source;
}

/** Reads the power state of this computer for its platform; undefined when it cannot. */
async function readPowerNow(platform: NodeJS.Platform): Promise<PowerReading | undefined> {
  if (platform === "linux") {
    const root = "/sys/class/power_supply";
    const names = await readdir(root).catch(() => [] as string[]);
    const read = (n: string, f: string) => readFile(join(root, n, f), "utf8").then((s) => s.trim(), () => undefined);
    const supplies = await Promise.all(names.slice(0, 16).map(async (n) => ({ type: await read(n, "type"), online: await read(n, "online"), status: await read(n, "status") })));
    return parseLinuxPower(supplies);
  }
  if (platform === "darwin") return parsePmset(await run("pmset", ["-g", "batt"]));
  if (platform === "win32") return (await windowsPower?.().catch(() => undefined)) ?? parseWinBattery(await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_Battery).BatteryStatus"]));
  return undefined;
}

/** How long a power reading is kept (ms): the router may ask often, the platform is read once a minute at most. */
export const POWER_CACHE_MS = 60_000;
/** The same on Windows, where each reading starts PowerShell. */
export const WIN_POWER_CACHE_MS = 10 * 60_000;
let cached: { at: number; value: PowerReading | undefined } | undefined;

/**
 * This computer's battery and power source, read at most once a minute (Windows: every 10 minutes, and only once on a
 * computer without a battery).
 *
 * @param platform - The platform (default: this one).
 * @param now - The clock (ms).
 */
export async function readPower(platform: NodeJS.Platform = process.platform, now = Date.now()): Promise<PowerReading | undefined> {
  if (cached) {
    const win = platform === "win32";
    if (win && cached.value?.battery === false) return cached.value;
    if (now - cached.at < (win ? WIN_POWER_CACHE_MS : POWER_CACHE_MS)) return cached.value;
  }
  const value = await readPowerNow(platform).catch(() => undefined);
  cached = { at: now, value };
  return value;
}

/**
 * This computer's profile: system memory, the largest graphics card's memory, and its power.
 *
 * @param vramMb - Reads the largest graphics card's memory in MB (undefined: none found).
 * @param power - Reads the power state (default {@link readPower}).
 * @param game - Whether a game runs now (default: no).
 */
export async function localProfile(vramMb: () => Promise<number | undefined>, power: () => Promise<PowerReading | undefined> = () => readPower(), game: () => boolean = () => false): Promise<DeviceProfile> {
  const [v, p] = await Promise.all([vramMb().catch(() => undefined), power().catch(() => undefined)]);
  return {
    ramMb: Math.round(totalmem() / 1024 ** 2),
    ...(v && v > 0 ? { vramMb: Math.round(v) } : {}),
    ...(p ? { battery: p.battery, ...(p.power ? { power: p.power } : {}) } : {}),
    ...(game() ? { game: true } : {}),
  };
}
