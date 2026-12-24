/**
 * The computer's drives, for PC Health's storage scan: every local fixed drive (C:, D:, E:… on Windows; the system
 * disk and other mounted volumes on macOS and Linux), plus removable and network drives marked as such so the page
 * leaves them unticked. System and pseudo file systems (proc, tmpfs, snap images, macOS' hidden system volumes) are
 * never listed.
 *
 * Only fixed commands with fixed arguments are run (PowerShell's Win32_LogicalDisk, then wmic as a fallback, then
 * probing the letters); nothing the page sends ever reaches a command line.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, statfs } from "node:fs/promises";
import { homedir } from "node:os";

/** What a drive is: a disk inside the computer, a USB stick / card / external disk, or a share on the network. */
export type DriveKind = "fixed" | "removable" | "network";

/** One drive. */
export interface LocalDrive {
  /** "D:" on Windows, the mount point elsewhere. The page sends this back; it is matched against this list only. */
  id: string;
  /** The folder its walk starts from ("D:\\", "/mnt/data"). */
  root: string;
  /** The volume's name, when it has one ("Games"). */
  label?: string;
  kind: DriveKind;
  totalBytes: number;
  freeBytes: number;
  /** The drive Windows / the system runs from (its scan is the person's own folders, never the system's). */
  system?: true;
}

/** A mount found in the system's mount table, before its space is read. */
export interface MountEntry {
  root: string;
  kind: DriveKind;
  system?: true;
}

/** Windows' Win32_LogicalDisk DriveType values that are listed (5 = CD/DVD and 6 = RAM disk are not). */
const WIN_TYPES: Record<number, DriveKind> = { 2: "removable", 3: "fixed", 4: "network" };

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** One Win32_LogicalDisk row as a drive, or undefined when it is not a listed kind or has no letter. */
function winDrive(row: Record<string, unknown>, systemDrive: string): LocalDrive | undefined {
  const id = String(row.DeviceID ?? "").trim().toUpperCase();
  const kind = WIN_TYPES[Number(row.DriveType)];
  if (!/^[A-Z]:$/.test(id) || !kind) return undefined;
  const label = String(row.VolumeName ?? "").trim().slice(0, 64);
  return { id, root: `${id}\\`, ...(label ? { label } : {}), kind, totalBytes: num(row.Size), freeBytes: num(row.FreeSpace), ...(id === systemDrive ? { system: true as const } : {}) };
}

/** Sorts the system drive first, then fixed, removable and network drives, each by name. */
function order(list: LocalDrive[]): LocalDrive[] {
  const rank = (d: LocalDrive) => (d.system ? 0 : d.kind === "fixed" ? 1 : d.kind === "removable" ? 2 : 3);
  return list.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
}

/**
 * Drives from PowerShell's `Get-CimInstance Win32_LogicalDisk | Select DeviceID,DriveType,Size,FreeSpace,VolumeName |
 * ConvertTo-Json` (one object or a list). A card reader with no card has no size; it is still listed (0 bytes).
 *
 * @param text - The JSON PowerShell printed.
 * @param systemDrive - The system drive ("C:").
 */
export function parseWinDrivesJson(text: string, systemDrive = "C:"): LocalDrive[] {
  let data: unknown;
  try {
    data = JSON.parse(text.trim() || "[]");
  } catch {
    return [];
  }
  const rows = (Array.isArray(data) ? data : [data]).filter((r): r is Record<string, unknown> => !!r && typeof r === "object");
  return order(rows.map((r) => winDrive(r, systemDrive.toUpperCase())).filter((d): d is LocalDrive => !!d));
}

/**
 * Drives from `wmic logicaldisk get DeviceID,DriveType,FreeSpace,Size,VolumeName /format:csv` (older Windows, where
 * PowerShell is missing or blocked). The first line with "DeviceID" names the columns.
 *
 * @param text - wmic's output.
 * @param systemDrive - The system drive ("C:").
 */
export function parseWmicCsv(text: string, systemDrive = "C:"): LocalDrive[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const head = lines.findIndex((l) => /(^|,)DeviceID(,|$)/i.test(l));
  if (head < 0) return [];
  const cols = lines[head]!.split(",").map((c) => c.trim());
  const rows = lines.slice(head + 1).map((l) => {
    const cells = l.split(",");
    return Object.fromEntries(cols.map((c, i) => [c, cells[i]?.trim() ?? ""]));
  });
  return order(rows.map((r) => winDrive(r, systemDrive.toUpperCase())).filter((d): d is LocalDrive => !!d));
}

/** File systems that are not disks (kernel, memory, containers, snap images); never listed. */
const PSEUDO_FS = new Set([
  "proc", "sysfs", "devtmpfs", "devpts", "tmpfs", "ramfs", "cgroup", "cgroup2", "securityfs", "pstore", "efivarfs", "bpf",
  "tracefs", "debugfs", "configfs", "fusectl", "mqueue", "hugetlbfs", "autofs", "binfmt_misc", "overlay", "squashfs", "nsfs",
  "rpc_pipefs", "selinuxfs", "devfs", "fdesc", "nullfs", "fuse.gvfsd-fuse", "fuse.portal", "fuse.snapfuse", "fuse.lxcfs",
  "fuse.xdg-document-portal",
]);
/** File systems that live on another computer. */
const NETWORK_FS = new Set(["nfs", "nfs4", "cifs", "smb3", "smbfs", "afpfs", "webdav", "sshfs", "fuse.sshfs", "fuse.rclone", "9p", "drvfs", "davfs", "ftp"]);
/** Linux folders whose mounts belong to the system (boot partitions, package images, containers' layers). */
const LINUX_SYSTEM_MOUNTS = ["/boot", "/efi", "/snap", "/var", "/usr", "/proc", "/sys", "/dev", "/run", "/tmp", "/etc", "/opt"];

/** Undoes /proc/mounts' octal escapes ("\040" is a space). */
const unescapeMount = (s: string) => s.replace(/\\([0-7]{3})/g, (_m, o: string) => String.fromCharCode(parseInt(o, 8)));

const under = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);

/**
 * Volumes from Linux's /proc/mounts: real disks only (no pseudo file systems, loop images or system partitions);
 * mounts under /media and /run/media are removable; shares (NFS, SMB, sshfs, WSL's Windows drives) are network.
 * The same disk mounted twice is listed once (its first mount point).
 *
 * @param text - The contents of /proc/mounts.
 */
export function parseLinuxMounts(text: string): MountEntry[] {
  const out: MountEntry[] = [];
  const devices = new Set<string>();
  for (const line of text.split("\n")) {
    const [rawDev, rawRoot, fs] = line.trim().split(/\s+/);
    if (!rawDev || !rawRoot || !fs || PSEUDO_FS.has(fs) || rawDev.startsWith("/dev/loop")) continue;
    const root = unescapeMount(rawRoot);
    const removable = under(root, "/media") || under(root, "/run/media");
    if (root !== "/" && !removable && LINUX_SYSTEM_MOUNTS.some((d) => under(root, d))) continue;
    const network = NETWORK_FS.has(fs) || rawDev.startsWith("//");
    if (!network && !rawDev.startsWith("/dev/")) continue;
    if (devices.has(rawDev)) continue;
    devices.add(rawDev);
    out.push({ root, kind: network ? "network" : removable ? "removable" : "fixed", ...(root === "/" ? { system: true as const } : {}) });
  }
  return out;
}

/**
 * Volumes from macOS' `mount` output ("/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)"): the system
 * disk ("/") and volumes under /Volumes. Hidden (nobrowse) and system volumes (/System/Volumes/…) are left out; a
 * volume without the "local" flag is a network share; other volumes under /Volumes are taken as external disks.
 *
 * @param text - `mount`'s output.
 */
export function parseMacMount(text: string): MountEntry[] {
  const out: MountEntry[] = [];
  for (const line of text.split("\n")) {
    const m = /^(.+?) on (.+) \(([^)]*)\)\s*$/.exec(line.trim());
    if (!m) continue;
    const root = m[2]!;
    const flags = m[3]!.split(",").map((f) => f.trim());
    const fs = flags[0] ?? "";
    if (PSEUDO_FS.has(fs) || flags.includes("nobrowse")) continue;
    if (root !== "/" && !root.startsWith("/Volumes/")) continue;
    const network = NETWORK_FS.has(fs) || !flags.includes("local");
    out.push({ root, kind: network ? "network" : root === "/" ? "fixed" : "removable", ...(root === "/" ? { system: true as const } : {}) });
  }
  return out;
}

/** Runs a fixed read-only command; its output, or "" when it fails. */
function run(file: string, args: string[]): Promise<string> {
  return new Promise((done) => execFile(file, args, { timeout: 15_000, windowsHide: true, maxBuffer: 4 * 1024 ** 2 }, (err, out) => done(err ? "" : String(out ?? ""))));
}

/** A mount's space, or undefined when it does not answer (an empty card reader, a share that went away). */
async function space(root: string): Promise<{ totalBytes: number; freeBytes: number } | undefined> {
  const s = await statfs(root).catch(() => undefined);
  return s ? { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize } : undefined;
}

/** Another way to get Windows' drives as `ConvertTo-Json` writes `Win32_LogicalDisk`; undefined means "read them yourself". */
export type WinDrivesSource = () => Promise<string | undefined>;

let winSource: WinDrivesSource | undefined;

/** Sets (or removes) the source asked first on Windows (kesherd-sensors.ts). */
export function setWindowsDrivesSource(next: WinDrivesSource | undefined): void {
  winSource = next;
}

/**
 * Every drive of this computer, the system drive first. Windows: PowerShell's Win32_LogicalDisk, then wmic, then the
 * letters that answer (all taken as fixed). macOS: `mount`. Linux: /proc/mounts. A volume that does not answer is
 * left out (except on Windows, where an empty card reader is listed with 0 bytes).
 *
 * @param platform - The system (for tests).
 */
export async function listDrives(platform = process.platform): Promise<LocalDrive[]> {
  if (platform === "win32") {
    const sys = (process.env.SystemDrive ?? "C:").toUpperCase();
    const ps = (await winSource?.().catch(() => undefined)) ?? await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType,Size,FreeSpace,VolumeName | ConvertTo-Json -Compress"]);
    let list = parseWinDrivesJson(ps, sys);
    if (!list.length) list = parseWmicCsv(await run("wmic", ["logicaldisk", "get", "DeviceID,DriveType,FreeSpace,Size,VolumeName", "/format:csv"]), sys);
    if (list.length) return list;
    const found: LocalDrive[] = [];
    for (const l of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
      const root = `${l}:\\`;
      if (!existsSync(root)) continue;
      const s = await space(root);
      if (s) found.push({ id: `${l}:`, root, kind: "fixed", ...s, ...(`${l}:` === sys ? { system: true as const } : {}) });
    }
    return order(found);
  }
  const mounts = platform === "darwin" ? parseMacMount(await run("mount", [])) : parseLinuxMounts(await readFile("/proc/mounts", "utf8").catch(() => ""));
  if (!mounts.some((m) => m.root === "/")) mounts.unshift({ root: "/", kind: "fixed", system: true });
  const out: LocalDrive[] = [];
  for (const m of mounts) {
    const s = await space(m.root);
    if (!s) continue;
    const name = m.root === "/" ? "" : m.root.split("/").filter(Boolean).pop() ?? "";
    out.push({ id: m.root, root: m.root, ...(name ? { label: name.slice(0, 64) } : {}), kind: m.kind, ...s, ...(m.system ? { system: true as const } : {}) });
  }
  return order(out);
}

/**
 * The drive a folder is on: the drive whose root is the longest start of the path (Windows letters compared without
 * case). Used to tell which drive holds the person's home folder, whose scan is the person's own folders.
 *
 * @param drives - The listed drives.
 * @param path - A folder.
 */
export function driveFor(drives: LocalDrive[], path = homedir()): LocalDrive | undefined {
  const win = /^[A-Za-z]:/.test(path);
  const slash = win ? "\\" : "/";
  const norm = (p: string) => (win ? p.replace(/\//g, "\\").toLowerCase() : p);
  const p = norm(path);
  let best: LocalDrive | undefined;
  for (const d of drives) {
    // "D:\\" → "d:", "/" → "", "/mnt/data/" → "/mnt/data": then the path is the root itself or starts with root + slash.
    const r = norm(d.root).replace(/[\\/]+$/, "");
    if ((p === r || p.startsWith(r + slash)) && (!best || d.root.length > best.root.length)) best = d;
  }
  return best;
}
