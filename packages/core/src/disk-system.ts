/**
 * "Where did the space on C go" beyond folders (Windows only, read-only): the big system files (pagefile, hiberfil,
 * swapfile, MEMORY.DMP and Minidump, SoftwareDistribution\Download, Windows\Temp), the shadow-copy storage used
 * (`vssadmin list shadowstorage`), and WSL/Docker virtual disks (.vhdx) under the user's AppData; plus a free-space
 * history of the system drive (a point every 10 minutes, kept 48 hours) to say "C: dropped X GB since HH:MM".
 * Added after C lost ~55 GB in a few hours (2026-12) and the folder scan could not say where.
 *
 * Only reads sizes, names and times, never contents. Nothing is deleted.
 */
import { execFile } from "node:child_process";

/** A virtual disk file (WSL / Docker). */
export interface VhdxFile {
  path: string;
  bytes: number;
  /** Last write time, ISO. */
  lastWrite: string;
}

/** The system items, each in bytes (`null`: not there, or not readable without admin rights). */
export interface SystemDisk {
  at: string;
  pagefile: number | null;
  hiberfil: number | null;
  swapfile: number | null;
  /** MEMORY.DMP plus the Minidump folder. */
  memoryDmp: number | null;
  /** Space the shadow copies (restore points, File History) use. */
  shadowStorage: number | null;
  /** C:\Windows\SoftwareDistribution\Download. */
  swDistribution: number | null;
  /** C:\Windows\Temp. */
  windowsTemp: number | null;
  vhdx: VhdxFile[];
}

/** One point of the free-space history. */
export interface FreePoint {
  /** Milliseconds since the epoch. */
  at: number;
  /** Free bytes on the system drive. */
  free: number;
}

/** "C: dropped X GB since HH:MM". */
export interface FreeDrop {
  /** When the free space was at its highest in the history (ms). */
  since: number;
  /** How much less is free now than then. */
  bytes: number;
}

/** How long the history is kept, and the least gap between two points. */
export const FREE_HISTORY_MS = 48 * 3_600_000;
export const FREE_POINT_GAP_MS = 9 * 60_000;

const UNITS: Record<string, number> = { bytes: 1, byte: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 };

/** A number such as "1,234.5" or "1.234,5" or "12,5" as a number. */
function num(s: string): number {
  const c = s.lastIndexOf(","), d = s.lastIndexOf(".");
  if (c >= 0 && d >= 0) return Number(c > d ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, ""));
  return Number(c >= 0 ? s.replace(",", ".") : s);
}

/**
 * The shadow-copy storage in use, from `vssadmin list shadowstorage`. Each storage association is a block (separated
 * by an empty line) listing "used", "allocated" and "maximum" space, in that order; the first size of every block is
 * the used one. Not tied to English wording, so a localized Windows works too.
 *
 * @param text - The command's output.
 * @returns Bytes used, summed over associations; `null` when there is none or the output has no sizes.
 */
export function parseShadowStorage(text: string): number | null {
  let total: number | null = null;
  for (const block of text.split(/\r?\n[ \t]*\r?\n/)) {
    const m = /([\d][\d.,]*)\s*(bytes?|KB|MB|GB|TB)\b/i.exec(block);
    if (!m) continue;
    const v = num(m[1]!) * (UNITS[m[2]!.toLowerCase()] ?? 0);
    if (Number.isFinite(v)) total = (total ?? 0) + Math.round(v);
  }
  return total;
}

/**
 * The PowerShell program that gathers the system items as one JSON object (sizes in bytes or null; `vss` the raw text
 * of vssadmin). Reads only.
 */
export const SYSTEM_DISK_SCRIPT = String.raw`$ErrorActionPreference='SilentlyContinue'
$sd=$env:SystemDrive; if(-not $sd){$sd='C:'}
function F($p){ $i=Get-Item -LiteralPath $p -Force; if($i){[long]$i.Length}else{$null} }
function D($p){ if(Test-Path -LiteralPath $p){ [long](Get-ChildItem -LiteralPath $p -Recurse -Force -File | Measure-Object Length -Sum).Sum }else{$null} }
function Add($a,$b){ if($a -eq $null -and $b -eq $null){$null}else{[long]$a+[long]$b} }
$v=@(); foreach($r in @($env:LOCALAPPDATA,$env:APPDATA)){ if($r){ $v+=Get-ChildItem -LiteralPath $r -Recurse -Depth 7 -Force -Filter *.vhdx | ForEach-Object { @{path=$_.FullName;bytes=[long]$_.Length;lastWrite=$_.LastWriteTimeUtc.ToString('o')} } } }
$vss=(vssadmin list shadowstorage 2>&1 | Out-String)
@{ pagefile=(F "$sd\pagefile.sys"); hiberfil=(F "$sd\hiberfil.sys"); swapfile=(F "$sd\swapfile.sys");
 memoryDmp=(Add (F "$sd\Windows\MEMORY.DMP") (D "$sd\Windows\Minidump"));
 swDistribution=(D "$sd\Windows\SoftwareDistribution\Download"); windowsTemp=(D "$sd\Windows\Temp");
 vhdx=@($v); vss=$vss } | ConvertTo-Json -Depth 4 -Compress`;

/** What the PowerShell call answers (before {@link parseSystemDisk}). */
interface RawSystem {
  pagefile?: number | null;
  hiberfil?: number | null;
  swapfile?: number | null;
  memoryDmp?: number | null;
  swDistribution?: number | null;
  windowsTemp?: number | null;
  vhdx?: VhdxFile | VhdxFile[] | null;
  vss?: string;
}

/** A size from the JSON: a number, or null. */
const size = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * The PowerShell answer (JSON) as {@link SystemDisk}. Tolerates a single .vhdx coming as an object instead of a list.
 *
 * @param json - The script's output.
 * @param at - When it was read (ISO).
 * @returns The items, or `undefined` when the output is not JSON.
 */
export function parseSystemDisk(json: string, at = new Date().toISOString()): SystemDisk | undefined {
  let raw: RawSystem;
  try {
    raw = JSON.parse(json.trim()) as RawSystem;
  } catch {
    return undefined;
  }
  const list = raw.vhdx ? (Array.isArray(raw.vhdx) ? raw.vhdx : [raw.vhdx]) : [];
  const vhdx = list
    .filter((f) => f && typeof f.path === "string" && size(f.bytes) !== null)
    .map((f) => ({ path: f.path, bytes: f.bytes, lastWrite: String(f.lastWrite ?? "") }))
    .sort((a, b) => b.bytes - a.bytes);
  return {
    at,
    pagefile: size(raw.pagefile),
    hiberfil: size(raw.hiberfil),
    swapfile: size(raw.swapfile),
    memoryDmp: size(raw.memoryDmp),
    shadowStorage: parseShadowStorage(String(raw.vss ?? "")),
    swDistribution: size(raw.swDistribution),
    windowsTemp: size(raw.windowsTemp),
    vhdx,
  };
}

/**
 * Reads the system items with one PowerShell call (Windows only; up to 3 minutes).
 *
 * @param run - Runs a program and gives its output (tests give their own).
 * @returns The items, or `undefined` off Windows or when the call failed.
 */
export async function readSystemDisk(
  run: (file: string, args: string[]) => Promise<string> = (file, args) =>
    new Promise((done, fail) => execFile(file, args, { windowsHide: true, timeout: 180_000, maxBuffer: 4_000_000 }, (err, out) => (err ? fail(err) : done(String(out))))),
  platform: string = process.platform,
): Promise<SystemDisk | undefined> {
  if (platform !== "win32") return undefined;
  try {
    return parseSystemDisk(await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", SYSTEM_DISK_SCRIPT]));
  } catch {
    return undefined;
  }
}

/**
 * Adds a free-space point and drops what is older than 48 hours. A point less than 9 minutes after the last one is
 * not added (the history stays at one per 10 minutes however often it is asked).
 *
 * @param history - The history so far (oldest first).
 * @param point - The new reading.
 * @returns The new history (the same array when nothing was added and nothing expired).
 */
export function pushFree(history: FreePoint[], point: FreePoint): FreePoint[] {
  const last = history[history.length - 1];
  const keep = history.filter((p) => point.at - p.at <= FREE_HISTORY_MS);
  if (last && point.at - last.at < FREE_POINT_GAP_MS) return keep.length === history.length ? history : keep;
  return [...keep, point];
}

/**
 * How much free space was lost: from the highest free reading in the history to the latest one.
 *
 * @param history - The history (oldest first).
 * @param minBytes - The least drop worth telling (default 1 GB).
 * @returns The drop and when the free space was highest, or `undefined` when it did not drop that much.
 */
export function freeDrop(history: FreePoint[], minBytes = 1024 ** 3): FreeDrop | undefined {
  const now = history[history.length - 1];
  if (!now) return undefined;
  let peak = now;
  for (const p of history) if (p.free > peak.free) peak = p;
  const bytes = peak.free - now.free;
  return bytes >= minBytes ? { since: peak.at, bytes } : undefined;
}
