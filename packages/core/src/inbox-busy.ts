import { execFile } from "node:child_process";
import { resolve, sep } from "node:path";
import type { InboxBusy, InboxSettings } from "@kesher/shared";
import { EDITOR } from "./heavy-folder.js";
import { libraryGame } from "./game-signal.js";
import { NOT_HEAVY, programKey } from "./heavy-app.js";
import { parsePsLine } from "./proc-usage.js";

/**
 * "Not while the PC is busy" for the task inbox (Settings > Task inbox): Run waits while a game is running, while an
 * editor the user works in is open (Unreal, Unity, Godot, Blender), or while the graphics card has been busy for two
 * minutes. Antigravity works in Google's cloud, so these protect the user's own work (CPU, disk, network), not the card.
 */

/** What the busy check reads. */
export interface BusyInput {
  /** Names of running games (matched by their install folders). */
  games: string[];
  /** Names of running editors. */
  editors: string[];
  /** The busiest card's use now, in percent. */
  gpu?: number;
  /** Since when the card has been above the limit (ms since epoch), if it is. */
  gpuHighSince?: number;
  now: number;
}

/** How long the card must stay busy before it counts. */
export const GPU_BUSY_MS = 2 * 60_000;

/**
 * Whether the PC is free for an inbox run, and why not.
 *
 * @param i - What is running now.
 * @param s - The busy rules.
 */
export function inboxBusy(i: BusyInput, s: Pick<InboxSettings, "notWhileGame" | "notWhileEditor" | "gpuBusyPercent">): InboxBusy {
  const reasons: string[] = [];
  if (s.notWhileGame && i.games.length) reasons.push(`game: ${i.games.slice(0, 2).join(", ")}`);
  if (s.notWhileEditor && i.editors.length) reasons.push(`editor: ${[...new Set(i.editors)].slice(0, 2).join(", ")}`);
  if (s.gpuBusyPercent > 0 && i.gpu !== undefined && i.gpu >= s.gpuBusyPercent && i.gpuHighSince !== undefined && i.now - i.gpuHighSince >= GPU_BUSY_MS) reasons.push(`gpu: ${Math.round(i.gpu)}%`);
  return { free: reasons.length === 0, reasons, ...(i.gpu !== undefined ? { gpu: Math.round(i.gpu) } : {}) };
}

/** A running program: its name and, when the system says, its full path. */
export interface RunningProgram {
  name: string;
  path?: string;
  /** The process id (Windows only), to match the graphics card's per-process list. */
  pid?: number;
  /** Total processor time this process has used, seconds (for the "what counts as a game" processor rule). */
  cpuSec?: number;
  /** Memory this process holds, MB. */
  ramMb?: number;
}

/** A number from a tab-separated field, or undefined when it is empty or not a number. */
function numberOf(v: string | undefined): number | undefined {
  const n = v?.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/**
 * The programs running now (Windows: name and path; elsewhere: the command line's first word).
 *
 * @returns The list (empty when it cannot be read).
 */
export async function runningPrograms(): Promise<RunningProgram[]> {
  const win = process.platform === "win32";
  const [cmd, args] = win
    ? ["powershell", ["-NoProfile", "-Command", "Get-Process | ForEach-Object { \"$($_.ProcessName)`t$($_.Path)`t$($_.Id)`t$([math]::Round([double]$_.CPU,1).ToString([cultureinfo]::InvariantCulture))`t$([int]($_.WorkingSet64/1MB))\" }"]]
    : ["ps", ["-eo", "rss=,time=,args="]];
  const out = await new Promise<string>((ok) => execFile(cmd as string, args as string[], { windowsHide: true, timeout: 20_000, maxBuffer: 8 * 1024 * 1024 }, (_e, stdout) => ok(String(stdout ?? ""))));
  return out
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      if (win) {
        const [name, path, id, cpu, ram] = l.split("\t");
        const pid = Number(id);
        return { name: name ?? "", ...(path ? { path } : {}), ...(Number.isInteger(pid) && pid > 0 ? { pid } : {}), ...(numberOf(cpu) !== undefined ? { cpuSec: numberOf(cpu)! } : {}), ...(numberOf(ram) !== undefined ? { ramMb: numberOf(ram)! } : {}) };
      }
      // rss (KB), processor time, then the command line (the usage numbers: proc-usage.ts).
      const ps = parsePsLine(l);
      const first = ps?.first ?? l.trim().split(/\s+/)[0] ?? "";
      return { name: first.split("/").pop() ?? first, path: first, ...(ps ? { cpuSec: ps.cpuSec, ramMb: ps.ramMb } : {}) };
    });
}

/**
 * Games and editors among the running programs: by the stores' install folders, and by game library folders for
 * games missing from that list.
 *
 * @param programs - From {@link runningPrograms}.
 * @param gameFolders - Install folders of the games found on this PC (pc-games.ts), with their names.
 */
export function busyPrograms(programs: RunningProgram[], gameFolders: Array<{ name: string; folder: string }>): { games: string[]; editors: string[] } {
  const folders = gameFolders.filter((g) => g.folder).map((g) => ({ name: g.name, prefix: resolve(g.folder).toLowerCase() + sep }));
  const games = new Set<string>();
  const editors: string[] = [];
  for (const p of programs) {
    if (EDITOR.test(p.name) && !/hub|helper|crash|service|launcher/i.test(p.name)) editors.push(p.name);
    // Windows' own programs (ShellHost, explorer, ...) and anything run from the Windows folder are never a game, even
    // when a store lists a folder that holds them (found 19.12: ShellHost paused local work with no game open).
    const notHeavy = NOT_HEAVY.has(programKey(p.name)) || /^[a-z]:[\\/]windows[\\/]/i.test(p.path ?? "");
    const path = p.path?.toLowerCase();
    let hit = false;
    if (path && !notHeavy)
      for (const f of folders)
        if (path.startsWith(f.prefix)) {
          games.add(f.name);
          hit = true;
        }
    // Not in the stores' list (installed after the last read, or a store KesherAI does not read, e.g. Rockstar):
    // a program started from a game library folder still counts (game-signal.ts), unless it is one of the programs
    // that never count (Wallpaper Engine's wallpaper64 lives in steamapps\common and kept the inbox paused all night).
    const lib = hit || notHeavy ? undefined : libraryGame(p.path);
    if (lib) games.add(lib);
  }
  return { games: [...games], editors };
}

/**
 * Steam apps that are tools, not games (Steam marks them "Tool" or "Application" in its binary appinfo.vdf, which
 * the scanner does not read; the appmanifest has no type). Wallpaper Engine runs all day, so counting it kept the
 * task inbox paused.
 */
const STEAM_NOT_GAMES = new Set([
  "431960", // Wallpaper Engine
  "250820", // SteamVR
  "228980", // Steamworks Common Redistributables
  "1070560", "1391110", "1628350", // Steam Linux Runtime (scout, soldier, sniper)
  "629520", // Soundpad
  "1905180", // OBS Studio
  "993090", // Lossless Scaling
  "431730", // Aseprite
  "365670", // Blender (counted as an editor instead)
  "404790", // Godot Engine (counted as an editor instead)
]);

/** Names of Steam tools, for ones not in {@link STEAM_NOT_GAMES} (other Proton versions, dedicated servers, SDKs). */
const STEAM_TOOL_NAME = /^(Wallpaper Engine|SteamVR|Proton\b|Steam Linux Runtime|Steamworks\b|Soundpad|OBS Studio|Lossless Scaling)|Dedicated Server$|\bSDK$|Redistributables?$/i;

/**
 * Whether a found app is a Steam tool rather than a game.
 *
 * @param g - One entry from pc-games.ts `findGamesAndStoreApps`.
 */
export function isSteamTool(g: { name: string; source: string; steamAppId?: string }): boolean {
  return g.source === "steam" && ((!!g.steamAppId && STEAM_NOT_GAMES.has(g.steamAppId)) || STEAM_TOOL_NAME.test(g.name.trim()));
}

/**
 * The install folders that count as games for the busy check: Steam, Epic and Xbox PC games only. Plain Microsoft
 * Store apps (Phone Link's "CrossDevice", Photos, …) and Steam tools ({@link isSteamTool}: Wallpaper Engine,
 * SteamVR, …) are not games, and counting them kept the inbox paused.
 *
 * @param found - What pc-games.ts `findGamesAndStoreApps` returned.
 * @returns Name and folder of each game that has a folder.
 */
export function gameFoldersForBusy(found: Array<{ name: string; source: string; folder?: string; steamAppId?: string }>): Array<{ name: string; folder: string }> {
  return found.flatMap((g) => (g.folder && g.source !== "store" && !isSteamTool(g) ? [{ name: g.name, folder: g.folder }] : []));
}

/** How old the program list may be for a decision (start a task, the watchdog): 30 s, as before. */
export const PROGRAMS_FRESH_MS = 30_000;
/** How old it may be when a page only shows the state (the Tasks page polls while open, also from the phone). */
export const PROGRAMS_VIEW_MS = 120_000;

/**
 * The running-program list, read again only when it is too old for the caller (WORK_LIST "still polling `Get-Process`"):
 * a decision wants it at most 30 s old, a page that only shows the state takes one up to 2 minutes old, so an open
 * Tasks page no longer starts a PowerShell `Get-Process` every 30 s by itself. Reads that overlap share one run.
 */
export class ProgramsCache {
  private at = 0;
  private list: RunningProgram[] = [];
  private reading?: Promise<RunningProgram[]>;

  /**
   * @param read - Reads the list ({@link runningPrograms}; a fake in tests).
   * @param now - The clock (ms).
   */
  constructor(private readonly read: () => Promise<RunningProgram[]> = runningPrograms, private readonly now: () => number = Date.now) {}

  /**
   * The list, read again when older than `maxAgeMs`.
   *
   * @param maxAgeMs - {@link PROGRAMS_FRESH_MS} for a decision, {@link PROGRAMS_VIEW_MS} for a page view.
   * @returns The list (empty when it cannot be read).
   */
  async get(maxAgeMs: number): Promise<RunningProgram[]> {
    if (this.at && this.now() - this.at <= maxAgeMs) return this.list;
    this.reading ??= this.read().catch(() => [] as RunningProgram[]).then((l) => {
      this.list = l;
      this.at = this.now();
      return l;
    }).finally(() => (this.reading = undefined));
    return this.reading;
  }
}
