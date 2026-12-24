/**
 * PC Health's disk manager, part 1: what to recommend and what must never be touched.
 *
 * Two pure pieces (no disk access, so they are tested with made-up paths):
 * - {@link guardPath}: the never-delete list. Every delete or move goes through it, whoever asked (a recommendation,
 *   the person browsing, the phone). Windows itself, Program Files, the user's own folders, virtual disks (WSL and
 *   Docker `.vhdx` hold real work), the pagefile and the drive root all answer "no".
 * - {@link matchRule} / {@link recommend}: the known places that fill a drive, each with a risk (`safe`, `check`,
 *   `never`), a reason in Hebrew and English and what can be done about it. Rules are declarative (like BleachBit's
 *   CleanerML): adding one is adding a row.
 *
 * Risk meaning: `safe` = comes back by itself, deleted for good without asking; `check` = probably fine but the person
 * decides, moved to quarantine (undo for 7 days); `never` = KesherAI shows it and explains, but never removes it.
 */
import { homedir, platform as osPlatform, tmpdir } from "node:os";
import { posix, win32 } from "node:path";
import type { DiskIndex, IndexNode } from "./disk-index.js";

/** How risky it is to remove something. */
export type DiskRisk = "safe" | "check" | "never";

/**
 * What can be done: `clean` empties a folder but keeps it, `delete` removes it for good, `quarantine` moves it aside
 * (undo for 7 days), `empty-recycle` empties the Recycle Bin, `advice` is only an explanation (compact, move).
 */
export type DiskAction = "clean" | "delete" | "quarantine" | "empty-recycle" | "advice";

/** The places and names of this computer that the rules need. */
export interface DiskEnv {
  plat: NodeJS.Platform;
  /** The drive root being managed (`C:\\`, or the home folder elsewhere). */
  drive: string;
  home: string;
  local: string;
  roaming: string;
  programData: string;
  windir: string;
  temp: string;
}

/**
 * Reads the places from the environment.
 *
 * @param plat - The platform (tests give their own).
 * @param env - The environment variables.
 * @param home - The home folder.
 * @param temp - The temp folder.
 */
export function diskEnv(plat = osPlatform(), env: NodeJS.ProcessEnv = process.env, home = homedir(), temp = tmpdir()): DiskEnv {
  if (plat !== "win32") return { plat, drive: home, home, local: `${home}/.local/share`, roaming: `${home}/.config`, programData: "/var/lib", windir: "/usr", temp };
  const sys = env.SystemDrive ?? "C:";
  return {
    plat,
    drive: `${sys}\\`,
    home,
    local: env.LOCALAPPDATA ?? win32.join(home, "AppData", "Local"),
    roaming: env.APPDATA ?? win32.join(home, "AppData", "Roaming"),
    programData: env.ProgramData ?? env.PROGRAMDATA ?? `${sys}\\ProgramData`,
    windir: env.SystemRoot ?? env.windir ?? `${sys}\\Windows`,
    temp,
  };
}

const pathOf = (e: DiskEnv) => (e.plat === "win32" ? win32 : posix);

/** A path in one comparable form: absolute, one separator style, no trailing separator, lower case on Windows. */
export function normPath(p: string, e: DiskEnv): string {
  const m = pathOf(e);
  let n = m.normalize(p).replace(e.plat === "win32" ? /[\\/]+/g : /\/+/g, m.sep);
  if (n.length > m.parse(n).root.length) n = n.replace(/[\\/]+$/, "");
  return e.plat === "win32" ? n.toLowerCase() : n;
}

/** Whether `child` is `parent` or inside it (both already normalized). */
export function within(child: string, parent: string, e: DiskEnv): boolean {
  const s = pathOf(e).sep;
  return child === parent || child.startsWith(parent.endsWith(s) ? parent : parent + s);
}

/** Why a path may not be removed. */
export type GuardReason = "not-absolute" | "drive-root" | "system" | "program-files" | "user-folder" | "home" | "virtual-disk" | "wsl-docker" | "system-file" | "quarantine";

/** The explanation of each guard reason, for the screen. */
export const GUARD_TEXT: Record<GuardReason, { he: string; en: string }> = {
  "not-absolute": { he: "נתיב לא תקין", en: "Not a valid path" },
  "drive-root": { he: "שורש הכונן — לא נוגעים", en: "The drive root — never touched" },
  system: { he: "קבצי Windows — מחיקה ידנית תשבור את המערכת", en: "Windows files — deleting by hand breaks the system" },
  "program-files": { he: "תוכנות מותקנות — מסירים דרך 'התקנה והסרה'", en: "Installed programs — remove them through Apps & features" },
  "user-folder": { he: "התיקיות האישיות שלך (מסמכים, תמונות, שולחן עבודה…)", en: "Your personal folders (documents, pictures, desktop…)" },
  home: { he: "תיקיית הבית שלך", en: "Your home folder" },
  "virtual-disk": { he: "דיסק וירטואלי — יש בו מערכת שלמה (WSL, Docker, מכונה וירטואלית). לא נמחק לעולם", en: "A virtual disk — a whole system lives in it (WSL, Docker, a VM). Never deleted" },
  "wsl-docker": { he: "נתוני WSL / Docker — לא נמחק לעולם", en: "WSL / Docker data — never deleted" },
  "system-file": { he: "קובץ מערכת (pagefile, hiberfil, מידע על שחזור…)", en: "A system file (pagefile, hiberfil, restore data…)" },
  quarantine: { he: "ההסגר של KesherAI — מתרוקן לבד אחרי 7 ימים, ואפשר לבטל מהרשימה", en: "KesherAI's quarantine — empties itself after 7 days; undo from the list" },
};

/** The quarantine folder's name at a drive or volume root (disk-fix.ts `trashRoot`). */
export const QUARANTINE_DIR = ".kesher_trash";

/**
 * Whether a path is KesherAI's own quarantine or inside it. Its items are already removed (kept 7 days for undo, then
 * purged), so no recommendation, duplicate or media list looks inside it, and the guard refuses to touch it by hand.
 * The index still counts its size, because that space is really used until the purge.
 *
 * @param path - Any path (Windows or POSIX separators).
 */
export function inQuarantine(path: string): boolean {
  return path.split(/[\\/]/).some((s) => s.toLowerCase() === QUARANTINE_DIR);
}

const VM_DISK = /\.(vhdx?|avhdx|vmdk|vdi|qcow2?|vhd)$/i;
const SYSTEM_FILES = new Set(["pagefile.sys", "hiberfil.sys", "swapfile.sys", "system volume information", "$recycle.bin", "$winreagent", "recovery", "boot", "bootmgr", "efi"]);

/** The system places a cleanup may touch (and only these, by exact path): see {@link ELEVATED_TARGETS}. */
function systemCleanupTargets(e: DiskEnv): string[] {
  return ELEVATED_TARGETS.map((t) => normPath(t.path(e), e));
}

/**
 * The never-delete list. Called before every removal or move.
 *
 * @param path - The path someone wants to remove.
 * @param e - The places of this computer.
 * @returns `{ ok: true }`, or `{ ok: false, reason }`.
 */
export function guardPath(path: string, e: DiskEnv): { ok: true } | { ok: false; reason: GuardReason } {
  const m = pathOf(e);
  if (typeof path !== "string" || !path || path.includes("\0") || !m.isAbsolute(path) || path.split(/[\\/]/).includes("..")) return { ok: false, reason: "not-absolute" };
  const p = normPath(path, e);
  if (p === m.parse(p).root || p === normPath(e.drive, e)) return { ok: false, reason: "drive-root" };
  if (inQuarantine(p)) return { ok: false, reason: "quarantine" };
  // The exact system places a cleanup is allowed to empty (Windows\Temp, SoftwareDistribution\Download…).
  if (systemCleanupTargets(e).some((t) => within(p, t, e))) return { ok: true };
  const base = m.basename(p);
  if (VM_DISK.test(base)) return { ok: false, reason: "virtual-disk" };
  if (SYSTEM_FILES.has(base)) return { ok: false, reason: "system-file" };
  const home = normPath(e.home, e);
  if (p === home) return { ok: false, reason: "home" };
  if (e.plat === "win32") {
    if (within(p, normPath(e.windir, e), e) || within(p, normPath(`${e.drive}Windows`, e), e)) return { ok: false, reason: "system" };
    for (const pf of ["Program Files", "Program Files (x86)"]) if (within(p, normPath(`${e.drive}${pf}`, e), e)) return { ok: false, reason: "program-files" };
    if (within(p, normPath(`${e.drive}Users`, e), e) && !within(p, home, e)) {
      // Another user's folder: not ours to touch.
      return { ok: false, reason: "user-folder" };
    }
    if (m.dirname(p) === normPath(`${e.drive}Users`, e) || p === normPath(e.programData, e) || p === normPath(`${e.drive}Users`, e)) return { ok: false, reason: "user-folder" };
    // Docker Desktop and WSL's own folders (their data is a .vhdx, and the folder around it is theirs).
    const low = p.replace(/\\/g, "/");
    if (/\/(docker|wsl)(\/|$)/.test(low) && /\/(appdata|programdata)\//.test(low)) return { ok: false, reason: "wsl-docker" };
    if (/\/appdata\/local\/packages\/(canonicalgrouplimited|thedebianproject|kalilinux|mkopensuse|wsl)[^/]*(\/|$)/.test(low)) return { ok: false, reason: "wsl-docker" };
  }
  // macOS / Linux: the system's own folders (a mounted drive's root is a drive-root already).
  if (e.plat !== "win32" && /^\/(system|usr|bin|sbin|etc|boot|library|applications|proc|sys|dev)(\/|$)/i.test(p) && !within(p, normPath(e.home, e), e)) return { ok: false, reason: "system" };
  // The home folder's direct children (Documents, Desktop, Downloads itself, .ssh, AppData…) and AppData's own roots.
  if (m.dirname(p) === home) return { ok: false, reason: "user-folder" };
  if (new Set([normPath(e.local, e), normPath(e.roaming, e), normPath(m.dirname(e.local), e)]).has(p)) return { ok: false, reason: "user-folder" };
  return { ok: true };
}

/** One known place or name, what it is and what to do. */
export interface DiskRule {
  id: string;
  risk: DiskRisk;
  action: DiskAction;
  /** Needs the administrator helper (one UAC) to remove. */
  admin?: boolean;
  he: string;
  en: string;
  /** Exact folders or files (resolved from the environment). */
  paths?: (e: DiskEnv) => string[];
  /** A regular expression over the normalized path written with "/" (case-insensitive), for names inside known parents. */
  pattern?: RegExp;
  /** Only this kind of entry. */
  kind?: "dir" | "file";
  /** The entry must be at least this many days old (by its modified time; skipped when the age is not known). */
  minAgeDays?: number;
}

/**
 * An extra source of rules (imported lists, see disk-import-rules.ts). Consulted after the built-in table, so a
 * built-in rule always wins, and its rules still pass through the never-delete guard in {@link toRec}.
 */
export interface RuleSource {
  match(path: string, kind: "dir" | "file", e: DiskEnv): DiskRule | undefined;
  /** How many rules it holds. */
  size?: number;
}

/**
 * The system places the administrator helper may empty. The helper's script is made only from these (by id), never
 * from a path that came in with a request.
 */
export const ELEVATED_TARGETS: Array<{ id: string; path: (e: DiskEnv) => string; kind: "contents" | "file" }> = [
  { id: "win-temp", path: (e) => win32.join(e.windir, "Temp"), kind: "contents" },
  { id: "win-update-download", path: (e) => win32.join(e.windir, "SoftwareDistribution", "Download"), kind: "contents" },
  { id: "win-minidump", path: (e) => win32.join(e.windir, "Minidump"), kind: "contents" },
  { id: "win-memory-dmp", path: (e) => win32.join(e.windir, "MEMORY.DMP"), kind: "file" },
];

const sysPath = (id: string) => (e: DiskEnv) => [ELEVATED_TARGETS.find((t) => t.id === id)!.path(e)];
const loc = (...p: string[]) => (e: DiskEnv) => p.map((x) => pathOf(e).join(e.local, ...x.split("\\")));

/** The known places, in the order they are tried. */
export const DISK_RULES: DiskRule[] = [
  { id: "user-temp", risk: "safe", action: "clean", kind: "dir", paths: (e) => [e.temp, pathOf(e).join(e.local, "Temp")], he: "קבצים זמניים של התוכנות. נוצרים מחדש לפי הצורך", en: "Programs' temporary files. Created again when needed" },
  { id: "win-temp", risk: "safe", action: "clean", admin: true, kind: "dir", paths: sysPath("win-temp"), he: "קבצים זמניים של Windows. דורש הרשאת מנהל (אישור אחד)", en: "Windows temporary files. Needs administrator rights (one prompt)" },
  { id: "win-update-download", risk: "safe", action: "clean", admin: true, kind: "dir", paths: sysPath("win-update-download"), he: "קבצי עדכוני Windows שכבר הורדו. Windows מוריד שוב אם צריך", en: "Windows Update files already downloaded. Windows downloads them again if needed" },
  { id: "win-minidump", risk: "safe", action: "clean", admin: true, kind: "dir", paths: sysPath("win-minidump"), he: "דוחות קריסה קטנים של Windows", en: "Windows' small crash reports" },
  { id: "win-memory-dmp", risk: "safe", action: "delete", admin: true, kind: "file", paths: sysPath("win-memory-dmp"), he: "דוח קריסה מלא של Windows (MEMORY.DMP)", en: "Windows' full crash dump (MEMORY.DMP)" },
  { id: "crash-dumps", risk: "safe", action: "clean", kind: "dir", paths: loc("CrashDumps"), he: "דוחות קריסה של תוכנות", en: "Programs' crash dumps" },
  { id: "shader-cache", risk: "safe", action: "clean", kind: "dir", paths: loc("D3DSCache", "NVIDIA\\DXCache", "NVIDIA\\GLCache", "AMD\\DxCache", "AMD\\DxcCache"), he: "מטמון שיידרים של כרטיס המסך. נבנה מחדש במשחקים (עלול לגרום לגמגום קצר בהפעלה הבאה)", en: "Graphics shader cache. Rebuilt by the games (a short stutter on the next launch)" },
  { id: "windows-cache", risk: "safe", action: "clean", kind: "dir", paths: loc("Microsoft\\Windows\\INetCache", "Microsoft\\Windows\\WER"), he: "מטמון אינטרנט ודוחות שגיאה של Windows", en: "Windows' internet cache and error reports" },
  { id: "browser-cache", risk: "safe", action: "clean", kind: "dir", pattern: /\/(chrome|edge|brave|chromium|vivaldi)\/user data\/[^/]+\/(cache|code cache|gpucache|shadercache|grshadercache)$/i, he: "מטמון הדפדפן (תמונות ואתרים שנשמרו). נבנה מחדש בגלישה. ההתחברויות וההיסטוריה לא נפגעות", en: "Browser cache (saved images and sites). Rebuilt while browsing. Sign-ins and history are not touched" },
  { id: "pkg-cache", risk: "safe", action: "clean", kind: "dir", paths: (e) => [pathOf(e).join(e.local, "npm-cache"), pathOf(e).join(e.roaming, "npm-cache"), pathOf(e).join(e.local, "pip", "Cache"), pathOf(e).join(e.local, "NuGet", "v3-cache"), pathOf(e).join(e.home, ".npm", "_cacache"), pathOf(e).join(e.home, ".cache", "pip")], he: "מטמון מנהלי חבילות (npm, pip, NuGet). מורידים מחדש כשצריך", en: "Package manager caches (npm, pip, NuGet). Downloaded again when needed" },
  { id: "hf-models", risk: "check", action: "quarantine", kind: "dir", paths: (e) => (e.plat === "win32" ? [pathOf(e).join(e.home, ".cache", "huggingface"), pathOf(e).join(e.home, ".cache", "torch")] : []), he: "מודלים שהורדו (Hugging Face / PyTorch). אפשר להוריד שוב, אבל זה גדול וארוך. נשמר 7 ימים להחזרה", en: "Downloaded models (Hugging Face / PyTorch). Can be downloaded again, but it is big and slow. Kept 7 days to undo" },
  { id: "unity-global-cache", risk: "safe", action: "clean", kind: "dir", paths: loc("Unity\\cache", "Unity\\Caches"), he: "מטמון Unity הכללי (חבילות ונכסים שהורדו). יורד מחדש כשצריך. לא בתוך פרויקטים", en: "Unity's shared cache (downloaded packages and assets). Downloaded again when needed. Not inside projects" },
  { id: "comfy-renders", risk: "check", action: "quarantine", kind: "dir", minAgeDays: 30, pattern: /\/comfyui(_[^/]+)?\/(output|temp)$/i, he: "תמונות שנוצרו ב-ComfyUI (output / temp), לפחות 30 יום. בדוק שאין בהן משהו שרוצים לשמור. נשמר 7 ימים להחזרה", en: "ComfyUI renders (output / temp), at least 30 days old. Check there is nothing you want to keep. Kept 7 days to undo" },
  { id: "unreal-ddc", risk: "safe", action: "clean", kind: "dir", pattern: /\/deriveddatacache$/i, he: "מטמון Unreal (DerivedDataCache). נבנה מחדש, אבל הפתיחה הראשונה של הפרויקט איטית", en: "Unreal's DerivedDataCache. Rebuilt, but the project's first open is slow" },
  // Coding checkpoints (checkpoints.ts): a store untouched for 7 days is safe to delete (the chat just loses that restore point).
  { id: "checkpoint-store-old", risk: "safe", action: "delete", kind: "dir", minAgeDays: 7, pattern: /\/\.kesher\/checkpoints\/(shared\/)?[^/]+\.git$/, he: "נקודות שחזור ישנות של צ'אטי קוד (לפחות 7 ימים). נשארות רק לשחזור; KesherAI שומר חדשות", en: "Old coding-chat restore points (at least 7 days). Only needed to restore; KesherAI saves new ones" },
  { id: "checkpoint-store", risk: "check", action: "quarantine", kind: "dir", pattern: /\/\.kesher\/checkpoints\/(shared\/)?[^/]+\.git$/, he: "נקודות שחזור של צ'אטי קוד. אם נמחק, אי אפשר לחזור לאותן נקודות. נשמר 7 ימים להחזרה", en: "Coding chats' restore points. Once removed, those points cannot be restored. Kept 7 days to undo" },
  { id: "recycle-bin", risk: "check", action: "empty-recycle", kind: "dir", pattern: /\/\$recycle\.bin$/i, he: "סל המיחזור. אלה קבצים שמחקת — בדוק שאין בו משהו שצריך", en: "The Recycle Bin: files you deleted. Check there is nothing you need" },
  { id: "unreal-intermediate", risk: "check", action: "quarantine", kind: "dir", pattern: /\/intermediate$/i, he: "קבצי בנייה זמניים של פרויקט (Unreal Intermediate). נבנים מחדש, אבל הבנייה הבאה ארוכה. נשמר 7 ימים להחזרה", en: "A project's temporary build files (Unreal Intermediate). Rebuilt, but the next build is long. Kept 7 days to undo" },
  { id: "node-modules", risk: "check", action: "quarantine", kind: "dir", pattern: /\/node_modules$/i, he: "תלויות של פרויקט (node_modules). חוזרות עם npm/pnpm install. נשמר 7 ימים להחזרה", en: "A project's dependencies (node_modules). Come back with npm/pnpm install. Kept 7 days to undo" },
  { id: "old-installer", risk: "check", action: "quarantine", kind: "file", minAgeDays: 60, pattern: /\/downloads\/[^/]+\.(exe|msi|msix|iso|dmg)$/i, he: "קובץ התקנה ישן בהורדות (לפחות 60 יום). אם התוכנה כבר מותקנת אין בו צורך. נשמר 7 ימים להחזרה", en: "An old installer in Downloads (at least 60 days). If the program is installed it is not needed. Kept 7 days to undo" },
  { id: "windows-old", risk: "check", action: "advice", admin: true, kind: "dir", paths: (e) => [`${e.drive}Windows.old`], he: "Windows הקודם (Windows.old). מסירים דרך 'ניקוי הדיסק' של Windows, לא ידנית", en: "The previous Windows (Windows.old). Remove it with Windows' Disk Cleanup, not by hand" },
  { id: "hiberfil", risk: "check", action: "advice", kind: "file", pattern: /\/hiberfil\.sys$/i, he: "קובץ השינה (היברנציה). אם לא משתמשים בשינה: 'powercfg /h off' במנהל משחרר אותו. לא נמחק ידנית", en: "The hibernation file. If you do not hibernate, 'powercfg /h off' as administrator frees it. Not deleted by hand" },
  { id: "vhdx", risk: "never", action: "advice", kind: "file", pattern: /\.(vhdx?|avhdx)$/i, he: "דיסק וירטואלי (WSL / Docker). לא נמחק לעולם. אפשר לכווץ אותו (תפוס הרבה יותר ממה שבשימוש) או להעביר לכונן אחר", en: "A virtual disk (WSL / Docker). Never deleted. It can be compacted (it holds more than is in use) or moved to another drive" },
  { id: "pagefile", risk: "never", action: "advice", kind: "file", pattern: /\/(pagefile|swapfile)\.sys$/i, he: "קובץ הדפדוף של Windows. נדרש למערכת. הקטנה רק דרך הגדרות הזיכרון הווירטואלי", en: "Windows' paging file. The system needs it. Shrink it only in the virtual memory settings" },
  { id: "winsxs", risk: "never", action: "advice", kind: "dir", pattern: /\/windows\/winsxs$/i, he: "מאגר הרכיבים של Windows. לא נמחק ידנית. 'DISM /StartComponentCleanup' מנקה אותו בבטחה", en: "Windows' component store. Never deleted by hand. 'DISM /StartComponentCleanup' cleans it safely" },
];

/** The paths of a rule on one platform only (empty elsewhere). */
const only = (plat: NodeJS.Platform, ...rel: string[]) => (e: DiskEnv) => (e.plat === plat ? rel.map((r) => posix.join(e.home, r)) : []);
const onlyUnix = (...rel: string[]) => (e: DiskEnv) => (e.plat === "win32" ? [] : rel.map((r) => posix.join(e.home, r)));

/**
 * macOS and Linux places (pure rows, like the Windows ones). `~/.cache` as a whole is not listed: it also holds
 * things that are slow to get back (Hugging Face and LM Studio models), so only its known parts are.
 */
export const UNIX_RULES: DiskRule[] = [
  { id: "mac-caches", risk: "safe", action: "clean", kind: "dir", paths: only("darwin", "Library/Caches"), he: "מטמון התוכנות ב-macOS (Library/Caches). נבנה מחדש לפי הצורך", en: "macOS app caches (Library/Caches). Rebuilt when needed" },
  { id: "mac-logs", risk: "safe", action: "clean", kind: "dir", paths: only("darwin", "Library/Logs"), he: "קבצי יומן של תוכנות ב-macOS", en: "macOS app logs" },
  { id: "mac-xcode-derived", risk: "safe", action: "clean", kind: "dir", paths: only("darwin", "Library/Developer/Xcode/DerivedData", "Library/Developer/CoreSimulator/Caches"), he: "קבצי בנייה של Xcode (DerivedData). נבנים מחדש, הבנייה הבאה איטית", en: "Xcode build files (DerivedData). Rebuilt, the next build is slow" },
  { id: "mac-xcode-archives", risk: "check", action: "quarantine", kind: "dir", paths: only("darwin", "Library/Developer/Xcode/iOS DeviceSupport", "Library/Developer/Xcode/Archives"), he: "ארכיונים ותמיכת מכשירים של Xcode. הארכיונים לא נבנים מחדש בקלות. נשמר 7 ימים להחזרה", en: "Xcode archives and device support. Archives are not easy to rebuild. Kept 7 days to undo" },
  { id: "unix-trash", risk: "check", action: "quarantine", kind: "dir", paths: onlyUnix(".Trash", ".local/share/Trash/files"), he: "הפח: קבצים שמחקת. בדוק שאין בו משהו שצריך. נשמר 7 ימים להחזרה", en: "The Trash: files you deleted. Check there is nothing you need. Kept 7 days to undo" },
  { id: "linux-cache", risk: "safe", action: "clean", kind: "dir", paths: onlyUnix(".cache/pip", ".cache/yarn", ".cache/pnpm", ".cache/thumbnails", ".cache/mesa_shader_cache", ".cache/nvidia/GLCache", ".cache/fontconfig", ".cache/go-build", ".cache/electron", ".cache/node-gyp", ".cache/typescript", ".npm/_cacache", ".cargo/registry/cache", ".gradle/caches"), he: "מטמון של מנהלי חבילות, תמונות ממוזערות ושיידרים. נבנה או יורד מחדש כשצריך", en: "Package manager, thumbnail and shader caches. Rebuilt or downloaded again when needed" },
  { id: "linux-browser-cache", risk: "safe", action: "clean", kind: "dir", pattern: /\/\.cache\/(google-chrome|chromium|microsoft-edge|brave-browser|vivaldi|mozilla\/firefox)[^/]*\/[^/]+\/(cache|code cache|gpucache|shadercache|grshadercache|cache2)$/i, he: "מטמון הדפדפן. נבנה מחדש בגלישה. ההתחברויות וההיסטוריה לא נפגעות", en: "Browser cache. Rebuilt while browsing. Sign-ins and history are not touched" },
  { id: "unix-model-cache", risk: "check", action: "quarantine", kind: "dir", paths: onlyUnix(".cache/huggingface", ".cache/torch", ".cache/lm-studio"), he: "מודלים שהורדו (Hugging Face / PyTorch). אפשר להוריד שוב, אבל זה גדול וארוך. נשמר 7 ימים להחזרה", en: "Downloaded models (Hugging Face / PyTorch). Can be downloaded again, but it is big and slow. Kept 7 days to undo" },
  { id: "unix-pkg-big", risk: "check", action: "quarantine", kind: "dir", paths: onlyUnix(".m2/repository", ".cargo/registry/src", ".local/share/pnpm/store"), he: "מאגר חבילות מקומי (Maven / Cargo / pnpm). חוזר בהורדה. נשמר 7 ימים להחזרה", en: "A local package store (Maven / Cargo / pnpm). Comes back by downloading. Kept 7 days to undo" },
];

/**
 * Dev artifacts that only count as one when a real project sits next to them (a `target` folder is just a name until
 * a `Cargo.toml` is beside it). {@link recommend} offers them; the route checks the project (disk-dev-projects.ts).
 */
export const PROJECT_RULES: DiskRule[] = [
  { id: "cargo-target", risk: "check", action: "quarantine", kind: "dir", pattern: /\/target$/, he: "תוצרי בנייה של Rust (target). נבנים מחדש עם cargo build, אבל הבנייה הבאה ארוכה. נשמר 7 ימים להחזרה", en: "Rust build output (target). Rebuilt by cargo build, but the next build is long. Kept 7 days to undo" },
  { id: "unreal-saved-junk", risk: "check", action: "quarantine", kind: "dir", pattern: /\/saved\/(logs|crashes|autosaves|webcache[^/]*)$/i, he: "יומנים, קריסות ושמירות אוטומטיות של פרויקט Unreal (Saved). שמירות המשחק וההגדרות לא נכללות. נשמר 7 ימים להחזרה", en: "An Unreal project's logs, crashes and autosaves (Saved). Save games and settings are not included. Kept 7 days to undo" },
];

/**
 * A Unity project's Library. "Library" is a common name, so the folder must also hold something only Unity puts there
 * (macOS has ~/Library); the project next to it is checked afterwards, like the other dev artifacts.
 */
const UNITY_LIBRARY: DiskRule = { id: "unity-library", risk: "check", action: "quarantine", kind: "dir", he: "תיקיית Library של פרויקט Unity. נבנית מחדש מה-Assets בפתיחה הבאה (ארוך), ופריסת החלונות של העורך מתאפסת. לסגור את Unity לפני כן. נשמרת 7 ימים להחזרה", en: "A Unity project's Library. Rebuilt from Assets on the next open (slow), and the editor's window layout is reset. Close Unity first. Kept 7 days to undo" };
const UNITY_LIBRARY_PARTS = new Set(["artifacts", "packagecache", "scriptassemblies"]);

/** A path in "/" form, lower case, for the rules' patterns. */
const slashed = (p: string) => p.replace(/\\/g, "/").toLowerCase();

/**
 * Finds the rule for one entry.
 *
 * @param path - Its full path.
 * @param kind - Folder or file.
 * @param e - The places of this computer.
 * @param ageDays - Days since the file was modified, when known (rules with `minAgeDays` need it).
 * @param extra - Imported rules, tried after the built-in ones.
 * @returns The first matching rule, if any.
 */
export function matchRule(path: string, kind: "dir" | "file", e: DiskEnv, ageDays?: number, extra?: RuleSource): DiskRule | undefined {
  const p = normPath(path, e);
  const s = slashed(p);
  for (const r of e.plat === "win32" ? DISK_RULES : [...DISK_RULES, ...UNIX_RULES]) {
    if (r.kind && r.kind !== kind) continue;
    if (r.minAgeDays !== undefined && (ageDays === undefined || ageDays < r.minAgeDays)) continue;
    if (r.paths?.(e).some((x) => normPath(x, e) === p)) return r;
    if (r.pattern?.test(s)) return r;
  }
  return extra?.match(path, kind, e);
}

/** The dev-artifact rule for a folder (needs the project check afterwards), if any. */
function matchProjectRule(path: string, e: DiskEnv, node: IndexNode): DiskRule | undefined {
  if (node.n.toLowerCase() === "library" && node.k?.some((c) => UNITY_LIBRARY_PARTS.has(c.n.toLowerCase()))) return UNITY_LIBRARY;
  const s = slashed(normPath(path, e));
  return PROJECT_RULES.find((r) => r.pattern?.test(s));
}

/** One recommendation: a place, what it is and what to do, with the risk after the guard. */
export interface DiskRec {
  /** Stable id (`rule:path`): the fix call sends only ids and the server finds the path again. */
  id: string;
  ruleId: string;
  path: string;
  kind: "dir" | "file";
  bytes: number;
  /** The rule's risk, raised to `never` when the guard says the path is protected. */
  risk: DiskRisk;
  action: DiskAction;
  admin: boolean;
  he: string;
  en: string;
  /** For a dev artifact: the project found next to it and the git state (disk-dev-projects.ts). */
  project?: { marker: string; git: "clean" | "dirty" | "none" | "unknown" };
}

/**
 * Turns a matched rule into a recommendation. The guard has the last word: a protected path is `never`, whatever the
 * rule says.
 */
export function toRec(rule: DiskRule, path: string, kind: "dir" | "file", bytes: number, e: DiskEnv): DiskRec {
  const g = guardPath(path, e);
  const blocked = !g.ok && rule.action !== "advice" && rule.action !== "empty-recycle";
  return {
    id: `${rule.id}:${path}`,
    ruleId: rule.id,
    path,
    kind,
    bytes,
    risk: blocked ? "never" : rule.risk,
    action: blocked ? "advice" : rule.action,
    admin: !!rule.admin,
    he: blocked ? GUARD_TEXT[(g as { reason: GuardReason }).reason].he : rule.he,
    en: blocked ? GUARD_TEXT[(g as { reason: GuardReason }).reason].en : rule.en,
  };
}

/** The smallest place worth a recommendation. */
export const MIN_REC_BYTES = 20 * 1024 ** 2;

/**
 * The recommendations for a whole-drive index: every known place found in it that is big enough, safest and largest
 * first. Does not look inside a place that matched (its parts would count twice).
 *
 * @param idx - The drive index.
 * @param e - The places of this computer.
 * @param now - The time now (ms), for the age of files.
 * @param minBytes - Smaller places are left out.
 * @param extra - Imported rules, tried after the built-in ones.
 */
export function recommend(idx: DiskIndex, e: DiskEnv, now = Date.now(), minBytes = MIN_REC_BYTES, extra?: RuleSource): DiskRec[] {
  const m = pathOf(e);
  const out: DiskRec[] = [];
  const walk = (n: IndexNode, path: string) => {
    for (const f of n.f ?? []) {
      const fp = m.join(path, f.n);
      const r = matchRule(fp, "file", e, (now - f.m) / 86_400_000, extra);
      if (r && f.b >= minBytes) out.push(toRec(r, fp, "file", f.b, e));
    }
    for (const k of n.k ?? []) {
      const kp = m.join(path, k.n);
      if (inQuarantine(k.n)) continue; // already removed; purged by itself after 7 days
      const r = matchRule(kp, "dir", e, undefined, extra) ?? matchProjectRule(kp, e, k);
      if (r) {
        if (k.b >= minBytes) out.push(toRec(r, kp, "dir", k.b, e));
        continue;
      }
      walk(k, kp);
    }
  };
  walk(idx.tree, idx.root);
  const order: Record<DiskRisk, number> = { safe: 0, check: 1, never: 2 };
  return out.sort((a, b) => order[a.risk] - order[b.risk] || b.bytes - a.bytes);
}

/** What the browse view shows beside a line: its risk, the rule that matched, and why it is protected. */
export interface EntryRisk {
  risk: DiskRisk | "none";
  ruleId?: string;
  /** What can be done with it. */
  action?: DiskAction;
  /** Why it is protected, when the guard says no. */
  protectedReason?: GuardReason;
}

/**
 * The risk of one line while browsing. A protected path is `never`; a known place has its rule's risk; anything else is
 * `none` (it can still be removed by choice, with a confirmation and an undo, if the guard allows it).
 */
export function riskOf(path: string, kind: "dir" | "file", e: DiskEnv, ageDays?: number, extra?: RuleSource): EntryRisk {
  const r = matchRule(path, kind, e, ageDays, extra);
  const g = guardPath(path, e);
  if (r) {
    const rec = toRec(r, path, kind, 0, e);
    return { risk: rec.risk, ruleId: r.id, action: rec.action, ...(!g.ok && rec.risk === "never" ? { protectedReason: g.reason } : {}) };
  }
  return g.ok ? { risk: "none" } : { risk: "never", protectedReason: g.reason };
}
