/**
 * PC Health's disk manager, part 4: Windows' own cleaning tools, from a FIXED list.
 *
 * Rules of this file:
 * - The list {@link WIN_TASKS} is the only thing that can run. A request carries only a task id; there is no free text,
 *   no path and no argument anywhere in a script (a script is the task's own constant text).
 * - Every task is `check` (never `safe`): it needs the person's confirmation, and it is explained first (reason, what
 *   it frees, what it risks, whether it can be undone).
 * - These are Windows' own tools. Nothing is moved to quarantine because nothing of ours is moved: the tool decides
 *   what goes. Where a task can be reversed (hibernation) the ledger says how; where not, the text says so first.
 * - One elevated helper runs them (one Windows prompt), through {@link runElevatedScript} (disk-fix.ts).
 * - Everything is written to the same ledger as the other fixes (mode `system-task`).
 */
import { type DiskEnv } from "./disk-rules.js";

/** One fixed Windows task. */
export interface WinTask {
  id: "disk-cleanup" | "component-cleanup" | "windows-old" | "hibernate-off";
  risk: "check";
  he: string;
  en: string;
  /** What can go wrong, in plain words (shown before the confirmation). */
  riskHe: string;
  riskEn: string;
  /** Whether the person can go back (and how, in words). `undoHe`/`undoEn` are shown after it ran. */
  undo?: { he: string; en: string };
  /** The PowerShell text, a constant. Never built from a request. */
  script: string;
}

/**
 * The `cleanmgr /sagerun` set: Disk Cleanup places that are safe to empty (they come back by themselves). The Recycle
 * Bin and `Previous Installations` (Windows.old) are NOT in it: each has its own, separately confirmed task.
 */
export const CLEANMGR_SAFE_KEYS = [
  "Temporary Files",
  "Thumbnail Cache",
  "Windows Error Reporting Files",
  "Delivery Optimization Files",
  "Downloaded Program Files",
  "Internet Cache Files",
  "Update Cleanup",
] as const;

/** The profile number `cleanmgr /sageset:N` stores and `/sagerun:N` reads. High, so it never meets one the person made. */
const SAGE = 4217;

/** Marks (registry `StateFlags`) the given Disk Cleanup places for profile {@link SAGE}, then runs it and waits. */
const sage = (keys: readonly string[]) =>
  [
    "$ErrorActionPreference='Stop'",
    `$base='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VolumeCaches'`,
    ...keys.map((k) => `Set-ItemProperty -LiteralPath (Join-Path $base '${k}') -Name 'StateFlags${SAGE}' -Value 2 -Type DWord -Force`),
    `Start-Process -FilePath "$env:SystemRoot\\System32\\cleanmgr.exe" -ArgumentList '/sagerun:${SAGE}' -Wait`,
  ].join("\n");

/** The fixed list. Order is the order the person sees. */
export const WIN_TASKS: readonly WinTask[] = [
  {
    id: "disk-cleanup",
    risk: "check",
    he: "ניקוי הדיסק של Windows (cleanmgr): קבצים זמניים, תמונות ממוזערות, דוחות שגיאה, קבצי אופטימיזציית מסירה, ניקוי עדכונים",
    en: "Windows Disk Cleanup (cleanmgr): temporary files, thumbnails, error reports, delivery optimization files, update cleanup",
    riskHe: "בטוח יחסית: Windows יוצר את הקבצים האלה מחדש. עלול להימשך כמה דקות. לא נוגע בסל המיחזור וב-Windows.old",
    riskEn: "Fairly safe: Windows makes these files again. It can take a few minutes. It does not touch the Recycle Bin or Windows.old",
    script: sage(CLEANMGR_SAFE_KEYS),
  },
  {
    id: "component-cleanup",
    risk: "check",
    he: "ניקוי מאגר הרכיבים של Windows (DISM /StartComponentCleanup): מסיר גרסאות ישנות של רכיבי מערכת שעודכנו",
    en: "Windows component store cleanup (DISM /StartComponentCleanup): removes old versions of updated system components",
    riskHe: "הכלי הרשמי של Microsoft ולכן בטוח, אבל ארוך (דקות עד עשרות דקות) ואחריו אי אפשר להסיר עדכונים ישנים. בלי ResetBase",
    riskEn: "Microsoft's own tool, so safe, but long (minutes to tens of minutes), and afterwards old updates cannot be uninstalled. No ResetBase",
    script: "$ErrorActionPreference='Stop'\n& \"$env:SystemRoot\\System32\\Dism.exe\" /Online /Cleanup-Image /StartComponentCleanup\nif ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
  },
  {
    id: "windows-old",
    risk: "check",
    he: "הסרת Windows.old (Windows הקודם) דרך ניקוי הדיסק של Windows",
    en: "Remove Windows.old (the previous Windows) through Windows Disk Cleanup",
    riskHe: "אין דרך חזרה: אחרי ההסרה אי אפשר לחזור לגרסת Windows הקודמת, וקבצים שנשארו שם יימחקו. בדוק שהכול במקומו לפני כן",
    riskEn: "No way back: afterwards you cannot return to the previous Windows, and files left in it are deleted. Check everything is in place first",
    script: sage(["Previous Installations"]),
  },
  {
    id: "hibernate-off",
    risk: "check",
    he: "כיבוי שינה עמוקה (powercfg /h off): משחרר את hiberfil.sys (בערך 40% מהזיכרון)",
    en: "Turn hibernation off (powercfg /h off): frees hiberfil.sys (about 40% of the memory)",
    riskHe: "ללא שינה עמוקה וללא 'הפעלה מהירה' של Windows (עלול להאט מעט את האתחול). אפשר להחזיר בכל עת",
    riskEn: "No hibernation and no Windows 'Fast Startup' (boot may be slightly slower). Can be turned back on at any time",
    undo: { he: "להחזרה: powercfg /h on כמנהל", en: "To undo: powercfg /h on as administrator" },
    script: "$ErrorActionPreference='Stop'\n& \"$env:SystemRoot\\System32\\powercfg.exe\" /h off\nif ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
  },
];

/** A task by id, or undefined for anything not on the fixed list. */
export function winTask(id: unknown): WinTask | undefined {
  return typeof id === "string" ? WIN_TASKS.find((t) => t.id === id) : undefined;
}

/**
 * The one script the elevated helper runs for these task ids: the tasks' constant texts in list order, once each.
 * An id that is not on the list is dropped (never an error that leaks into a script).
 */
export function winTaskScript(ids: readonly string[]): string {
  const want = new Set(ids);
  return WIN_TASKS.filter((t) => want.has(t.id)).map((t) => t.script).join("\n");
}

/** What a task run reports. */
export interface WinTaskResult {
  id: WinTask["id"];
  /** Bytes the drive gained (free space after minus before), 0 when it did not grow or could not be read. */
  freed: number;
}

/** What {@link runWinTask} needs from outside (replaced in tests: nothing real runs there). */
export interface WinTaskDeps {
  e: DiskEnv;
  /** Runs a PowerShell script elevated and waits (one Windows prompt). */
  elevatedScript: (script: string) => Promise<void>;
  /** Free bytes on the system drive now. */
  freeBytes: () => Promise<number>;
  /** Writes the ledger line. */
  note: (entry: { task: WinTask["id"]; bytes: number }) => Promise<void>;
}

/**
 * Runs one fixed Windows task after the guards: Windows only, the id on the list, and the person's confirmation.
 *
 * @param id - A task id (anything else is refused).
 * @param confirm - The person confirmed, after seeing the reason and the risk.
 * @param d - Where and with what.
 * @throws When refused or when Windows did not give administrator rights.
 */
export async function runWinTask(id: unknown, confirm: boolean, d: WinTaskDeps): Promise<WinTaskResult> {
  const t = winTask(id);
  if (!t) throw new Error("Not a known Windows task.");
  if (d.e.plat !== "win32") throw new Error("Windows tasks run on Windows only.");
  if (!confirm) throw new Error("Needs the person's confirmation.");
  const before = await d.freeBytes().catch(() => 0);
  await d.elevatedScript(t.script);
  const after = await d.freeBytes().catch(() => 0);
  const freed = Math.max(0, after - before);
  await d.note({ task: t.id, bytes: freed });
  return { id: t.id, freed };
}

/** The list as the screen needs it: reason, risk and undo hint, never the script. */
export function winTaskCards(): Array<Pick<WinTask, "id" | "risk" | "he" | "en" | "riskHe" | "riskEn" | "undo">> {
  return WIN_TASKS.map(({ id, risk, he, en, riskHe, riskEn, undo }) => ({ id, risk, he, en, riskHe, riskEn, ...(undo ? { undo } : {}) }));
}
