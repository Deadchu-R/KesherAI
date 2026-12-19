/**
 * The automatic light profile (Roee, 27.11: "detect heavy apps and apply a profile automatically"). A detector reads a
 * snapshot every few seconds (a known game from game-watch.ts, the foreground app when it covers the whole screen, and,
 * when it is read, a process using much of the graphics card), and after two looks in a row the PC counts as busy; it is
 * free again after a quiet minute. A controller applies the profile: frees the graphics card's models (the guard's
 * `unloadLoaded`), lowers the priority of the model processes still running (ComfyUI), optionally holds the CPU pool
 * and the task inbox's local runs, and brings the models back when asked.
 * Research: docs/research/r-20261127-02.md.
 */
import { execFile } from "node:child_process";
import { FULLSCREEN_PLATFORMS, fullscreenPlatformOf, readLinuxFullscreen, readMacFullscreen, type FullscreenPlatform } from "./fullscreen-posix.js";
import { ttlCached } from "./ttl-cache.js";
import { releaseMinutes, type GameSignal } from "./game-signal.js";

/** What a program in the per-program list does: always counts as heavy ("light"), or never does ("ignore"). */
export type ProgramRule = "light" | "ignore";

/** The settings (Settings › Computer): `config.lightProfile`. The full game mode is the defaults below. */
export interface LightProfileSettings {
  /** The whole feature. */
  enabled: boolean;
  /** On heavy: unload the models on the graphics card (the guard's free). */
  unloadGpu: boolean;
  /** On heavy: leave the small models on the processor running; off unloads them too and nothing runs on them. */
  keepCpuPool: boolean;
  /** On heavy: all new LOCAL work waits (self-work, local-model tasks, ComfyUI and media jobs); cloud executors go on. */
  pauseInbox: boolean;
  /**
   * On heavy: chat goes to the small CPU model (the gate/chat role stays loaded even when the CPU pool is stopped), so
   * a chat does not load the big model back into the game's card. Only for chats on a local model.
   */
  chatOnCpu: boolean;
  /** When done (a minute after the game closes): load the main chat model back (otherwise models load when something asks). */
  reloadWhenDone: boolean;
  /**
   * On heavy: a local run in progress (self-work on the local model) is paused at once and put back, not failed, and
   * goes on after the game. Undefined counts as on.
   */
  stopRuns?: boolean;
  /** Everything comes back once the game has been closed this many minutes (1-30; undefined: 3, game-signal.ts). */
  releaseMinutes?: number;
  /** What counts as "a game" by resource use (Settings › Computer); undefined = the defaults. See {@link Thresholds}. */
  thresholds?: Partial<Thresholds>;
  /** Which defaults the saved settings were last migrated to (see `migrateGameMode`); not shown. */
  v?: number;
  /** Program (game or process name, lower case, no .exe) → rule. */
  programs: Record<string, ProgramRule>;
  /** Platforms whose full-screen reader is switched off (a reader that misbehaves on one system); none by default. */
  fullscreenOff?: FullscreenPlatform[];
}

/** The defaults of before the full game mode (Roee, 29.11); saved settings equal to these move to {@link LIGHT_DEFAULTS}. */
export const LIGHT_DEFAULTS_V1 = { enabled: true, unloadGpu: true, keepCpuPool: true, pauseInbox: false, reloadWhenDone: false } as const;

/** The defaults: the full game mode ("while I play: all models off, tasks paused, everything freed"). */
export const LIGHT_DEFAULTS: LightProfileSettings = { enabled: true, unloadGpu: true, keepCpuPool: false, pauseInbox: true, reloadWhenDone: true, chatOnCpu: false, stopRuns: true, releaseMinutes: 3, v: 3, programs: {} };

/** The CPU roles that answer a chat on the small model (the gate's model is the chat role's copy or its own). */
export const CHAT_ROLES = ["chat", "gate"] as const;

/** How long after the game closes the chat model is loaded back. */
export const RELOAD_DELAY_MS = 60_000;

/**
 * Moves saved settings to the full game mode when they still equal the old defaults (a user's own choice stays).
 *
 * @param s - The saved settings (changed in place).
 * @returns Whether they were changed.
 */
export function migrateGameMode(s: LightProfileSettings): boolean {
  // v3 (Roee, 8.12: no local models while a game runs): the chat models no longer stay on the CPU by default.
  if (s.v === 2) {
    if (s.chatOnCpu === true) s.chatOnCpu = false;
    s.v = 3;
    return true;
  }
  if (s.v !== undefined && s.v >= 3) return false;
  const old = (Object.keys(LIGHT_DEFAULTS_V1) as Array<keyof typeof LIGHT_DEFAULTS_V1>).every((k) => s[k] === LIGHT_DEFAULTS_V1[k]);
  if (old) Object.assign(s, { keepCpuPool: false, pauseInbox: true, reloadWhenDone: true });
  s.v = 2;
  if (s.chatOnCpu === true) s.chatOnCpu = false;
  s.v = 3;
  return true;
}

/** One process using the graphics card (from the per-process GPU counters). */
export interface GpuProcess {
  name: string;
  vramMb: number;
  /** The 3D engine's use, percent. */
  gpuPct: number;
}

/** One look at the computer. */
export interface HeavySnapshot {
  /** Names of the known games running (game-watch.ts). */
  games: string[];
  /** Running process names (to match programs set to "light"). */
  programs?: string[];
  /** The foreground app when it covers its whole screen. */
  fullscreen?: string;
  /** Processes using the graphics card, when it is read. */
  gpu?: GpuProcess[];
  /** Processor and memory use per program, when the processor or memory rule is on. */
  usage?: ProgramUsage[];
}

/** Windows system and shell processes (keys as {@link programKey} makes them): the taskbar, Start, search, widgets, overlays. */
export const WINDOWS_SHELL = [
  "shellhost", "startmenuexperiencehost", "searchapp", "searchui", "cortana", "widgets", "widgetservice", "windowsinternal.composableshell.experiences.textinput.inputapp",
  "runtimebroker", "sihost", "ctfmon", "taskhostw", "fontdrvhost", "winlogon", "csrss", "smss", "wininit", "services", "lsass", "dllhost",
  "systemsettings", "systemsettingsbroker", "lockscreen", "logonui", "consent", "useroobebroker", "phoneexperiencehost", "crossdeviceresume",
  "gamebar", "gamebarftserver", "gamebarpresencewriter", "xboxgamebarwidgets", "screenclippinghost", "snippingtool", "securityhealthsystray",
  "nvcontainer", "nvdisplay.container", "nvidia overlay", "nvidia share", "radeonsoftware", "audiodg", "dwm", "explorer", "searchhost",
  "shellexperiencehost", "textinputhost", "applicationframehost", "lockapp",
] as const;

/** Programs that never count when they fill the screen or use the card: the shell, browsers, editors, KesherAI and its engines. */
export const NOT_HEAVY = new Set([
  "explorer", "dwm", "searchhost", "shellexperiencehost", "applicationframehost", "textinputhost", "lockapp",
  "chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc",
  "code", "devenv", "cursor", "windowsterminal", "powershell", "pwsh", "cmd",
  "kesherai", "kesher", "electron", "llama-server", "comfyui", "python", "python3", "ollama", "node",
  // Frame-generation helper, not a game (Roee, 8.12): never counts as a game by itself.
  "losslessscaling",
  // Live wallpaper (Wallpaper Engine) works the graphics card all day and is not a game (Roee, 9.12).
  "wallpaper32", "wallpaper64", "wallpaperservice32", "wallpaperservice64",
  // System and background services (the processor and memory rules would otherwise see them).
  "system", "idle", "registry", "memcompression", "svchost", "msmpeng", "searchindexer", "tiworker", "xorg", "gnome-shell", "systemd",
  // Windows shell parts: never a game, even when one covers the screen or wakes the card (found 19.12: ShellHost was
  // taken for a game and paused local self-work for hours while nothing was running).
  ...WINDOWS_SHELL,
]);

/** The gate for the graphics rule: more than this much video memory and more than this much 3D use (the defaults). */
export const GPU_VRAM_MB = 500;
export const GPU_PCT = 15; // 2026-12-10: was 30; a game (MiniXS) at 27.6% 3D use was missed and froze (Roee 23:08)
/**
 * Windows (WDDM) drivers often do not report a process's video memory ("-" in pmon, read as 0): a process whose
 * memory is unknown counts when its 3D use alone is this high.
 */
export const GPU_PCT_ALONE = 30; // 2026-12-10: was 60

/**
 * What counts as a game by how much a program takes (Roee, 8.12: "what counts as a game is by how much it takes").
 * The graphics numbers are on by default (as they always were); the processor and memory rules are off until the user
 * turns them on, so nothing changes by itself.
 */
export interface Thresholds {
  /** A program using more than this much video memory (MB) ... */
  vramMb: number;
  /** ... and more than this much of the card's 3D engine (percent). */
  gpuPct: number;
  /** A program whose video memory is not reported counts when its 3D use alone is this high (percent). */
  gpuPctAlone: number;
  /** Whether the processor rule is on. */
  cpuOn: boolean;
  /** A program using at least this share of the whole processor (percent of all cores) ... */
  cpuPct: number;
  /** ... for at least this many seconds in a row. */
  cpuSeconds: number;
  /** Whether the memory rule is on. */
  ramOn: boolean;
  /** A program holding at least this much memory (GB). */
  ramGb: number;
}

/** The defaults: today's graphics numbers, the processor and memory rules off (with a sensible number ready for when they are turned on). */
export const THRESHOLD_DEFAULTS: Thresholds = { vramMb: GPU_VRAM_MB, gpuPct: GPU_PCT, gpuPctAlone: GPU_PCT_ALONE, cpuOn: false, cpuPct: 50, cpuSeconds: 60, ramOn: false, ramGb: 8 };

/** The allowed range of each number (min, max). */
export const THRESHOLD_RANGE = {
  vramMb: [0, 262_144],
  gpuPct: [1, 100],
  gpuPctAlone: [1, 100],
  cpuPct: [1, 100],
  cpuSeconds: [10, 3600],
  ramGb: [1, 1024],
} as const satisfies Record<string, readonly [number, number]>;

/**
 * The saved thresholds with the defaults filled in and every number held to its range (a hand-edited or older config
 * never breaks the detector).
 *
 * @param t - The saved (possibly partial or missing) thresholds.
 */
export function resolveThresholds(t?: Partial<Thresholds>): Thresholds {
  const out: Thresholds = { ...THRESHOLD_DEFAULTS };
  for (const k of Object.keys(THRESHOLD_RANGE) as Array<keyof typeof THRESHOLD_RANGE>) {
    const v = t?.[k];
    if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.min(THRESHOLD_RANGE[k][1], Math.max(THRESHOLD_RANGE[k][0], Math.round(v)));
  }
  if (t?.cpuOn === true) out.cpuOn = true;
  if (t?.ramOn === true) out.ramOn = true;
  return out;
}

/** One program's use of the processor and memory (from the process list; see proc-usage.ts). */
export interface ProgramUsage {
  name: string;
  /** Share of the whole processor now (percent of all cores), over the last gap between two reads. */
  cpuPct: number;
  /** How many seconds in a row it has been at or above the processor limit (0 when under it). */
  cpuForS: number;
  /** Memory held, MB (the sum of the program's processes). */
  ramMb: number;
}

/** Looks in a row before it counts, and quiet time before it is over. */
export const HEAVY_AFTER_LOOKS = 2;
export const LIGHT_AFTER_MS = 60_000;

/**
 * A program's key for the list: lower case without the folder or `.exe`. `nvidia-smi pmon` cuts names to 15
 * characters, so `llama-server.exe` arrives as `llama-server.ex` (found 13.12: KesherAI's own engine then counted as
 * a game and paused local work); a cut-off `.e` / `.ex` goes too.
 *
 * @param name - A process or game name.
 */
export function programKey(name: string): string {
  return name.trim().replace(/^.*[\\/]/, "").replace(/\.(exe|ex|e)$/i, "").toLowerCase();
}

/** Why one program counts as a game: which rule, and the number that tripped it (for the "why is this a game" line). */
export interface HeavyReason {
  /** The program, as shown. */
  app: string;
  /** `game`: on the known-games list; `list`: set to "light" by the user; `fullscreen`; `gpu`; `cpu`; `ram`. */
  kind: "game" | "list" | "fullscreen" | "gpu" | "cpu" | "ram";
  /** The number that tripped it: gpu and cpu percent, ram in GB (one decimal). Not set for the first three kinds. */
  value?: number;
  /** The limit it passed (same unit as `value`). */
  limit?: number;
  /** `gpu`: the video memory (MB) when reported, 0 when the driver does not say. */
  vramMb?: number;
  /** `cpu`: the seconds it has held the limit. */
  seconds?: number;
}

/**
 * Which programs count as heavy in the snapshot, and why (the first rule that fits each program wins).
 *
 * @param s - The look.
 * @param programs - The per-program list (overrides every number rule).
 * @param t - The thresholds (defaults: today's numbers).
 * @returns One reason per program (empty when nothing is heavy).
 */
export function heavyReasons(s: HeavySnapshot, programs: Record<string, ProgramRule>, t: Thresholds = THRESHOLD_DEFAULTS): HeavyReason[] {
  const out = new Map<string, HeavyReason>();
  const add = (name: string, why: Omit<HeavyReason, "app">) => {
    const k = programKey(name);
    if (k && programs[k] !== "ignore" && (programs[k] === "light" || !NOT_HEAVY.has(k)) && !out.has(k)) out.set(k, { app: name.replace(/\.exe$/i, ""), ...why });
  };
  for (const g of s.games) add(g, { kind: "game" });
  for (const p of s.programs ?? []) if (programs[programKey(p)] === "light") add(p, { kind: "list" });
  if (s.fullscreen && !NOT_HEAVY.has(programKey(s.fullscreen))) add(s.fullscreen, { kind: "fullscreen" });
  for (const g of s.gpu ?? []) {
    const known = g.vramMb > 0;
    const heavy = known ? g.vramMb > t.vramMb && g.gpuPct > t.gpuPct : g.gpuPct >= t.gpuPctAlone;
    if (heavy && !NOT_HEAVY.has(programKey(g.name))) add(g.name, { kind: "gpu", value: Math.round(g.gpuPct), limit: known ? t.gpuPct : t.gpuPctAlone, vramMb: Math.round(g.vramMb) });
  }
  for (const u of s.usage ?? []) {
    if (t.cpuOn && u.cpuPct >= t.cpuPct && u.cpuForS >= t.cpuSeconds) add(u.name, { kind: "cpu", value: Math.round(u.cpuPct), limit: t.cpuPct, seconds: Math.round(u.cpuForS) });
    if (t.ramOn && u.ramMb >= t.ramGb * 1024) add(u.name, { kind: "ram", value: Math.round(u.ramMb / 102.4) / 10, limit: t.ramGb });
  }
  return [...out.values()];
}

/**
 * Which heavy programs the snapshot shows under the rules (the names of {@link heavyReasons}).
 *
 * @param s - The look.
 * @param programs - The per-program list.
 * @param t - The thresholds (defaults: today's numbers).
 * @returns Display names, deduplicated (empty when nothing is heavy).
 */
export function heavyHits(s: HeavySnapshot, programs: Record<string, ProgramRule>, t: Thresholds = THRESHOLD_DEFAULTS): string[] {
  return heavyReasons(s, programs, t).map((r) => r.app);
}

/** What the detector says after a look. */
export interface HeavyState {
  heavy: boolean;
  /** The programs that make it heavy (the last look that saw them). */
  apps: string[];
  /** Why each of them counts (the rule and the number that tripped it), same order as `apps`. */
  why: HeavyReason[];
  /** Set only on the look where it changed. */
  changed?: "on" | "off";
}

/** Turns looks into "heavy" / "light" with hysteresis: heavy after two looks in a row, light after a quiet time (a minute by default). */
export class HeavyAppDetector {
  private streak = 0;
  private quietSince: number | undefined;
  private state: { heavy: boolean; apps: string[]; why: HeavyReason[] } = { heavy: false, apps: [], why: [] };

  /**
   * @param now - The clock (tests pass a fake).
   */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Takes one look.
   *
   * @param s - The snapshot.
   * @param programs - The per-program list.
   * @param quietMs - How long it must be quiet before it is light again.
   * @param limits - The thresholds (defaults: today's numbers).
   */
  feed(s: HeavySnapshot, programs: Record<string, ProgramRule> = {}, quietMs = LIGHT_AFTER_MS, limits: Thresholds = THRESHOLD_DEFAULTS): HeavyState {
    const why = heavyReasons(s, programs, limits);
    const hits = why.map((r) => r.app);
    const t = this.now();
    let changed: HeavyState["changed"];
    if (hits.length) {
      this.streak++;
      this.quietSince = undefined;
      if (this.state.heavy) this.state = { heavy: true, apps: hits, why };
      else if (this.streak >= HEAVY_AFTER_LOOKS) {
        this.state = { heavy: true, apps: hits, why };
        changed = "on";
      }
    } else {
      this.streak = 0;
      this.quietSince ??= t;
      if (this.state.heavy && t - this.quietSince >= quietMs) {
        this.state = { heavy: false, apps: [], why: [] };
        changed = "off";
      }
    }
    return { ...this.state, ...(changed ? { changed } : {}) };
  }

  /** Forgets everything (the feature was turned off). @returns Whether it was heavy. */
  reset(): boolean {
    const was = this.state.heavy;
    this.streak = 0;
    this.quietSince = undefined;
    this.state = { heavy: false, apps: [], why: [] };
    return was;
  }
}

/**
 * Checks and merges a settings change from the interface.
 *
 * @param cur - The settings now.
 * @param body - The request body (anything).
 * @returns The new settings; unknown or badly typed fields are ignored, program names are cleaned (at most 200).
 */
export function mergeLightSettings(cur: LightProfileSettings, body: unknown): LightProfileSettings {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const out: LightProfileSettings = { ...cur, programs: { ...cur.programs } };
  for (const k of ["enabled", "unloadGpu", "keepCpuPool", "pauseInbox", "reloadWhenDone", "chatOnCpu", "stopRuns"] as const) if (typeof b[k] === "boolean") out[k] = b[k];
  if (b.releaseMinutes !== undefined) out.releaseMinutes = releaseMinutes(b.releaseMinutes);
  if (b.thresholds && typeof b.thresholds === "object" && !Array.isArray(b.thresholds)) {
    // Only the fields sent change (the rest keep what was saved); numbers are held to their range, switches must be booleans.
    const t = b.thresholds as Record<string, unknown>;
    const next: Partial<Thresholds> = { ...cur.thresholds };
    for (const k of Object.keys(THRESHOLD_RANGE) as Array<keyof typeof THRESHOLD_RANGE>) if (typeof t[k] === "number" && Number.isFinite(t[k])) next[k] = resolveThresholds({ [k]: t[k] })[k];
    for (const k of ["cpuOn", "ramOn"] as const) if (typeof t[k] === "boolean") next[k] = t[k];
    out.thresholds = next;
  }
  if (Array.isArray(b.fullscreenOff)) out.fullscreenOff = FULLSCREEN_PLATFORMS.filter((p) => (b.fullscreenOff as unknown[]).includes(p));
  if (b.programs && typeof b.programs === "object" && !Array.isArray(b.programs)) {
    const next: Record<string, ProgramRule> = {};
    for (const [name, rule] of Object.entries(b.programs)) {
      const k = programKey(name.slice(0, 120));
      if (k && (rule === "light" || rule === "ignore") && Object.keys(next).length < 200) next[k] = rule;
    }
    out.programs = next;
  }
  return out;
}

/** What the profile does to the rest of KesherAI (tests pass fakes). */
export interface LightActions {
  /** Unloads the models on the graphics card; the names of what was unloaded. */
  unloadGpu(): Promise<string[]>;
  /** Loads those back. */
  reloadGpu(names: string[]): Promise<void>;
  /** Whether a model is on the graphics card now; while heavy, one that came back (outside the guard) is unloaded again. */
  gpuLoaded?(): boolean;
  /**
   * Pauses the local runs in progress and puts them back (`on`), or lets them go on (`on` false).
   *
   * @returns What was paused (run names), empty when nothing ran.
   */
  stopRuns?(on: boolean, apps: string[]): Promise<string[]>;
  /** Unloads the CPU models and keeps every job off them (`on`), or lets them work again; the roles unloaded now. */
  stopCpu?(on: boolean, keep?: string[]): Promise<string[]>;
  /** Holds (or lets go of) all new local work. */
  holdLocal?(on: boolean): void;
  /**
   * Lowers the processor priority of the model processes still running (ComfyUI, a server left loaded), or gives
   * them back their own (`on` false). Called on every look while heavy, so a model started during the game is lowered too.
   */
  lowPriority?(on: boolean): void;
}

/** What the controller reads. */
export interface LightDeps {
  settings(): LightProfileSettings;
  actions: LightActions;
  /** The look at the computer. */
  look(): Promise<HeavySnapshot>;
  now?: () => number;
  log?: (line: string) => void;
  /** The shared "a game is running" signal (game-signal.ts): set at every look. */
  signal?: GameSignal;
  /** Runs `fn` after `ms` and returns the way to cancel it (tests pass a fake). */
  schedule?: (fn: () => void, ms: number) => () => void;
}

/** The status the interface shows. */
export interface LightStatus {
  on: boolean;
  enabled: boolean;
  apps: string[];
  /** Why each program counts as a game: the rule and the number that tripped it (empty when light). */
  why: HeavyReason[];
  /** Models unloaded by the profile, waiting to come back. */
  unloaded: string[];
  /** Chat goes to the small CPU model now (see {@link LightProfileSettings.chatOnCpu}). */
  chatOnCpu: boolean;
  /** Everything freed now: the models above and the CPU models. */
  freed: string[];
  /** What waits while it is on: `local-work` (new local tasks, media jobs), `cpu-models` (no job runs on them). */
  waits: Array<"local-work" | "cpu-models">;
  /** Local runs paused for the game (they go on after it). */
  runsPaused: string[];
  /** Minutes the game must be closed before everything comes back. */
  releaseMinutes: number;
  /** When the chat model loads back (ms since 1970), while that is scheduled. */
  reloadAt?: number;
  /**
   * "The models are back" after the game (shown for {@link BACK_SHOW_MS}): when, and the GPU models that loaded back
   * (empty when only the CPU models and the local work came back).
   */
  back?: { at: number; models: string[] };
}

/** How long the "models are back" line stays in the status after the game. */
export const BACK_SHOW_MS = 10 * 60_000;

/** Runs the detector on a timer and applies the profile when it changes. */
export class LightProfile {
  private readonly detector: HeavyAppDetector;
  private state: HeavyState = { heavy: false, apps: [], why: [] };
  private unloaded: string[] = [];
  /** CPU models unloaded by the profile (roles). */
  private cpuFreed: string[] = [];
  private cpuStopped = false;
  /** The CPU roles left running by the stop (the chat on the small model), as a key. */
  private cpuKeep = "";
  private localHeld = false;
  /** Whether the model processes' priority was lowered (given back when the profile ends). */
  private lowered = false;
  /** Local runs paused for the game. */
  private runsPaused: string[] = [];
  /** What a scheduled reload will load, and how to cancel it. */
  private pending: string[] = [];
  private cancelReload?: () => void;
  private reloadAt?: number;
  /** The last "models are back" moment (see {@link LightStatus.back}). */
  private back?: { at: number; models: string[] };
  private timer?: ReturnType<typeof setInterval>;
  private busy = false;

  /** @param d - The settings, the actions and the look. */
  constructor(private readonly d: LightDeps) {
    this.detector = new HeavyAppDetector(d.now);
  }

  /** Starts looking (one look at a time, never faster than every 5 seconds). @param everyMs - The gap, at least 5000. */
  start(everyMs = 10_000): void {
    this.timer ??= setInterval(() => void this.tick(), Math.max(5000, everyMs));
    this.timer.unref?.();
  }

  /** Stops looking. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One look and, when the state changed, the profile's actions. */
  async tick(): Promise<LightStatus> {
    if (this.busy) return this.status();
    this.busy = true;
    try {
      const s = this.d.settings();
      if (!s.enabled) {
        if (this.detector.reset()) await this.leave(s);
        this.state = { heavy: false, apps: [], why: [] };
        this.d.signal?.set(false, [], false);
        return this.status();
      }
      this.state = this.detector.feed(await this.d.look().catch(() => ({ games: [] })), s.programs, releaseMinutes(s.releaseMinutes) * 60_000, resolveThresholds(s.thresholds));
      // Every reader sees the same answer (game-signal.ts); set before the actions, so a start racing them is refused.
      // While a game runs no local model loads or answers (Roee 12.12: GTA 6 froze with a model on the card), whatever
      // the inbox switch says; the small chat model on the processor stays exempt in the guard.
      this.d.signal?.set(this.state.heavy, this.state.apps, true);
      if (this.state.changed === "on") {
        this.d.log?.(`light profile on (${this.state.apps.slice(0, 3).join(", ")})`);
        // The run first (its turn stops), then the card is freed under it: nothing reloads the model in between.
        if (s.stopRuns !== false && this.d.actions.stopRuns) this.runsPaused = await this.d.actions.stopRuns(true, this.state.apps).catch(() => []);
        // Back within the minute: the chat model that was waiting to come back stays on the list.
        this.cancelPendingReload();
        this.back = undefined;
        const fresh = s.unloadGpu ? await this.d.actions.unloadGpu().catch(() => []) : [];
        this.unloaded = [...new Set([...this.pending, ...fresh])];
        this.pending = [];
        this.d.log?.(gameLogLine(this.state.why, fresh, s.unloadGpu));
      } else if (this.state.changed === "off") await this.leave(s);
      else if (this.state.heavy && s.unloadGpu && this.d.actions.gpuLoaded?.()) {
        // A model came back during the game (a start outside the guard): freed again.
        const again = await this.d.actions.unloadGpu().catch(() => []);
        this.unloaded = [...new Set([...this.unloaded, ...again])];
      }
      // While heavy, the holds follow the settings (also when they are changed during the game).
      if (this.state.heavy) await this.applyHolds(s);
    } finally {
      this.busy = false;
    }
    return this.status();
  }

  /** Holds the CPU models and the local work as the settings say (each only when it changes). */
  private async applyHolds(s: LightProfileSettings): Promise<void> {
    const stopCpu = !s.keepCpuPool;
    const keep = stopCpu && s.chatOnCpu ? [...CHAT_ROLES] : [];
    if ((stopCpu !== this.cpuStopped || keep.join() !== this.cpuKeep) && this.d.actions.stopCpu) {
      const roles = await this.d.actions.stopCpu(stopCpu, keep).catch(() => []);
      this.cpuStopped = stopCpu;
      this.cpuKeep = keep.join();
      this.cpuFreed = stopCpu ? [...new Set([...this.cpuFreed, ...roles])] : [];
    }
    if (s.pauseInbox !== this.localHeld && this.d.actions.holdLocal) {
      this.d.actions.holdLocal(s.pauseInbox);
      this.localHeld = s.pauseInbox;
    }
    if (this.d.actions.lowPriority) {
      this.d.actions.lowPriority(true);
      this.lowered = true;
    }
  }

  private cancelPendingReload(): void {
    this.cancelReload?.();
    this.cancelReload = undefined;
    this.reloadAt = undefined;
  }

  /** Lets everything go at once; the chat model loads back after {@link RELOAD_DELAY_MS}. */
  private async leave(s: LightProfileSettings): Promise<void> {
    this.d.log?.("light profile off");
    if (this.cpuStopped) await this.d.actions.stopCpu?.(false).catch(() => []);
    if (this.localHeld) this.d.actions.holdLocal?.(false);
    // The paused run goes on after the holds are gone (its next turn may load the chat model again).
    if (this.runsPaused.length) await this.d.actions.stopRuns?.(false, []).catch(() => []);
    this.runsPaused = [];
    if (this.lowered) this.d.actions.lowPriority?.(false);
    this.lowered = false;
    this.cpuStopped = false;
    this.cpuKeep = "";
    this.localHeld = false;
    this.cpuFreed = [];
    const names = this.unloaded;
    this.unloaded = [];
    const now = this.d.now ?? Date.now;
    // Nothing to load back: the CPU models and the local work are back now.
    if (!s.reloadWhenDone || !names.length) {
      this.back = { at: now(), models: [] };
      return;
    }
    this.pending = names;
    const later = this.d.schedule ?? ((fn, ms) => {
      const h = setTimeout(fn, ms);
      h.unref?.();
      return () => clearTimeout(h);
    });
    this.reloadAt = now() + RELOAD_DELAY_MS;
    this.cancelReload = later(() => {
      const list = this.pending;
      this.pending = [];
      this.cancelReload = undefined;
      this.reloadAt = undefined;
      void this.d.actions.reloadGpu(list).then(
        () => void (this.back = { at: now(), models: list }),
        () => void (this.back = { at: now(), models: [] }),
      );
    }, RELOAD_DELAY_MS);
  }

  /** @returns Whether the light profile is on now. */
  active(): boolean {
    return this.state.heavy;
  }

  /** @returns The programs that make it heavy (empty when light or when the CPU pool stays on). */
  pausesCpuPool(): string[] {
    return this.state.heavy && !this.d.settings().keepCpuPool ? this.state.apps : [];
  }

  /** @returns The programs that send chat to the small CPU model (empty when light or when the setting is off). */
  chatsOnCpu(): string[] {
    return this.state.heavy && this.d.settings().chatOnCpu ? this.state.apps : [];
  }

  /** @returns The programs that hold the task inbox's local runs (empty when light or when the setting is off). */
  pausesInbox(): string[] {
    return this.state.heavy && this.d.settings().pauseInbox ? this.state.apps : [];
  }

  /** @returns What the interface shows. */
  status(): LightStatus {
    return {
      on: this.state.heavy,
      enabled: this.d.settings().enabled,
      apps: this.state.apps,
      why: this.state.why,
      unloaded: this.unloaded,
      freed: [...this.unloaded, ...this.cpuFreed],
      chatOnCpu: this.chatsOnCpu().length > 0,
      runsPaused: this.runsPaused,
      releaseMinutes: releaseMinutes(this.d.settings().releaseMinutes),
      waits: this.state.heavy ? [...(this.localHeld ? (["local-work"] as const) : []), ...(this.cpuStopped ? (["cpu-models"] as const) : [])] : [],
      ...(this.reloadAt ? { reloadAt: this.reloadAt } : {}),
      ...(!this.state.heavy && this.back && (this.d.now ?? Date.now)() - this.back.at < BACK_SHOW_MS ? { back: this.back } : {}),
    };
  }
}

/**
 * The one evidence line written when a game turns the profile on: what was seen and what was unloaded for it.
 *
 * @param why - The reasons (the first one is named, with its graphics use when the graphics rule found it).
 * @param unloaded - The models unloaded now.
 * @param unloadOn - Whether the profile unloads the card's models at all.
 * @returns e.g. `game: GTA6 (gpu 85%, vram 9000 MB) → local models unloaded (chat model)`.
 */
export function gameLogLine(why: readonly HeavyReason[], unloaded: readonly string[], unloadOn: boolean): string {
  const r = why[0];
  const use = r?.kind === "gpu" ? ` (gpu ${r.value ?? 0}%, vram ${r.vramMb ?? 0} MB)` : r ? ` (${r.kind})` : "";
  const after = !unloadOn ? "local models kept (unload is off)" : unloaded.length ? `local models unloaded (${unloaded.join(", ")})` : "local models unloaded (none were loaded)";
  return `game: ${r?.app ?? "?"}${use} → ${after}`;
}

/** The PowerShell that names the foreground app when it covers its whole screen (one spawn per look). */
const FULLSCREEN_PS = `
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Windows.Forms; using System.Drawing;
public static class KFg {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  public static string Get() {
    IntPtr h = GetForegroundWindow(); RECT r; uint pid;
    if (h == IntPtr.Zero || !GetWindowRect(h, out r)) return "";
    Rectangle b = Screen.FromHandle(h).Bounds;
    if (r.L > b.Left || r.T > b.Top || r.R < b.Right || r.B < b.Bottom) return "";
    GetWindowThreadProcessId(h, out pid);
    return System.Diagnostics.Process.GetProcessById((int)pid).ProcessName;
  }
}
"@
[KFg]::Get()
`;

/**
 * The foreground app's name when it covers its whole screen (Windows: a PowerShell helper; macOS: osascript; Linux on
 * X11: xprop, see fullscreen-posix.ts; on any failure or other system: undefined). Call it no more often than every few
 * seconds and never twice at once (Windows compiles a small helper each time).
 *
 * @param off - The platforms switched off in the settings (`fullscreenOff`); the reader of such a platform answers undefined.
 */
export function readFullscreen(off: readonly FullscreenPlatform[] = []): Promise<string | undefined> {
  const platform = fullscreenPlatformOf(process.platform);
  if (!platform || off.includes(platform)) return Promise.resolve(undefined);
  if (platform === "macos") return readMacFullscreen();
  if (platform === "linux") return readLinuxFullscreen();
  return readFullscreenKept();
}

/** The foreground look is kept 30 s (the light profile looks every 10 s, and each look compiled a helper in PowerShell). */
const readFullscreenKept = ttlCached(
  () => new Promise<string | undefined>((ok) => execFile("powershell", ["-NoProfile", "-NonInteractive", "-Command", FULLSCREEN_PS], { windowsHide: true, timeout: 15_000 }, (_e, out) => ok(String(out ?? "").trim() || undefined))),
  30_000,
);

/**
 * Per-process graphics use from `Get-Counter` output lines of the form `pid_<pid>_...<TAB>value` (for the GPU Process
 * Memory dedicated usage in bytes and the 3D engine's utilization). Pure, so it is tested; fed by gpu-watch.ts's Windows
 * fallback (typeperf) when nvidia-smi is missing or shows no use.
 *
 * @param mem - Lines `instance<TAB>bytes`.
 * @param util - Lines `instance<TAB>percent` for 3D engines.
 * @param names - Process id → name.
 */
export function parseGpuCounters(mem: string[], util: string[], names: Map<number, string>): GpuProcess[] {
  const pidOf = (inst: string) => Number(/pid_(\d+)/i.exec(inst)?.[1]);
  const by = new Map<number, GpuProcess>();
  const get = (pid: number) => by.get(pid) ?? (by.set(pid, { name: names.get(pid) ?? `pid ${pid}`, vramMb: 0, gpuPct: 0 }), by.get(pid)!);
  for (const l of mem) {
    const [inst = "", v = ""] = l.split("\t");
    const pid = pidOf(inst);
    if (Number.isFinite(pid)) get(pid).vramMb += Number(v) / 1024 ** 2 || 0;
  }
  for (const l of util) {
    const [inst = "", v = ""] = l.split("\t");
    const pid = pidOf(inst);
    if (Number.isFinite(pid) && /engtype_3D/i.test(inst)) get(pid).gpuPct += Number(v) || 0;
  }
  return [...by.values()];
}
