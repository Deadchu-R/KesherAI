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
function within(child: string, parent: string, e: DiskEnv): boolean {
  const s = pathOf(e).sep;
  return child === parent || child.startsWith(parent.endsWith(s) ? parent : parent + s);
}

/** Why a path may not be removed. */
export type GuardReason = "not-absolute" | "drive-root" | "system" | "program-files" | "user-folder" | "home" | "virtual-disk" | "wsl-docker" | "system-file";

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
};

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
  // The exact system places a cleanup is allowed to empty (Windows\Temp, SoftwareDistribution\Download…).
  if (systemCleanupTargets(e).some((t) => within(p, t, e))) return { ok: true };
  const base = m.basename(p);
  if (VM_DISK.test(base)) return { ok: false, reason: "virtual-disk" };
  if (SYSTEM_FILES.has(base)) return { ok: false, reason: "system-file" };
  const home = normPath(e.home, e);
  if (p === home) return { ok: false, reason: "home" };
  if (e.plat === "win32") {
    if (within(p, normPath(e.windir, e), e)) return { ok: false, reason: "system" };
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

/** A path in "/" form, lower case, for the rules' patterns. */
const slashed = (p: string) => p.replace(/\\/g, "/").toLowerCase();

/**
 * Finds the rule for one entry.
 *
 * @param path - Its full path.
 * @param kind - Folder or file.
 * @param e - The places of this computer.
 * @param ageDays - Days since the file was modified, when known (rules with `minAgeDays` need it).
 * @returns The first matching rule, if any.
 */
export function matchRule(path: string, kind: "dir" | "file", e: DiskEnv, ageDays?: number): DiskRule | undefined {
  const p = normPath(path, e);
  const s = slashed(p);
  for (const r of DISK_RULES) {
    if (r.kind && r.kind !== kind) continue;
    if (r.minAgeDays !== undefined && (ageDays === undefined || ageDays < r.minAgeDays)) continue;
    if (r.paths?.(e).some((x) => normPath(x, e) === p)) return r;
    if (r.pattern?.test(s)) return r;
  }
  return undefined;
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
 */
export function recommend(idx: DiskIndex, e: DiskEnv, now = Date.now(), minBytes = MIN_REC_BYTES): DiskRec[] {
  const m = pathOf(e);
  const out: DiskRec[] = [];
  const walk = (n: IndexNode, path: string) => {
    for (const f of n.f ?? []) {
      const fp = m.join(path, f.n);
      const r = matchRule(fp, "file", e, (now - f.m) / 86_400_000);
      if (r && f.b >= minBytes) out.push(toRec(r, fp, "file", f.b, e));
    }
    for (const k of n.k ?? []) {
      const kp = m.join(path, k.n);
      const r = matchRule(kp, "dir", e);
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
export function riskOf(path: string, kind: "dir" | "file", e: DiskEnv, ageDays?: number): EntryRisk {
  const r = matchRule(path, kind, e, ageDays);
  const g = guardPath(path, e);
  if (r) {
    const rec = toRec(r, path, kind, 0, e);
    return { risk: rec.risk, ruleId: r.id, action: rec.action, ...(!g.ok && rec.risk === "never" ? { protectedReason: g.reason } : {}) };
  }
  return g.ok ? { risk: "none" } : { risk: "never", protectedReason: g.reason };
}
