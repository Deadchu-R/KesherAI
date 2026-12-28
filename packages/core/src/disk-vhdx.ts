/**
 * PC Health's disk manager, part 5: WSL / Docker virtual disks (.vhdx).
 *
 * A virtual disk is NEVER deleted, moved or unregistered by KesherAI (the guard in disk-rules.ts says never). Two helps:
 * - "compact": WSL and Docker disks only grow; compacting gives back what the guest freed. Runs only after the person
 *   approved stopping WSL (it closes every WSL window and Docker's engine), through the elevated helper.
 * - "move to another drive": a proposal with steps for the person to follow (WSL's own `--manage --move`, no
 *   unregister, so the old disk is never removed by a step of ours). KesherAI runs none of them.
 */
import { type DiskEnv } from "./disk-rules.js";

/** One step shown to the person. */
export interface VhdxStep {
  id: string;
  he: string;
  en: string;
  /** A command to copy (display only; `<…>` parts are for the person to fill in). */
  command?: string;
  /** KesherAI runs this step itself (only in the compact plan, and only after the approval). */
  runs: boolean;
  /** The step needs the person's explicit approval first. */
  approval?: boolean;
}

/**
 * Whether a path may be given to the helper as a virtual disk: absolute Windows path of a `.vhdx` file with only plain
 * characters (no quotes, typographic ones included, no control characters, no wildcards, no `..`), so it can sit inside a script as constant text.
 */
export function validVhdxPath(path: unknown): path is string {
  return typeof path === "string" && path.length < 260 && /^[A-Za-z]:\\[^"'`$;&|<>*?\r\n\0%\u2018-\u201b]+\.vhdx$/i.test(path) && !path.split(/[\\/]/).includes("..");
}

/**
 * The plan for one virtual disk.
 *
 * @param kind - `compact` (run by KesherAI after approval) or `move` (steps for the person).
 * @param path - The disk's path (from the index).
 * @param e - The places of this computer (Windows only).
 */
export function vhdxPlan(kind: "compact" | "move", path: string, e: DiskEnv): { ok: true; steps: VhdxStep[] } | { ok: false; error: string } {
  if (e.plat !== "win32") return { ok: false, error: "Virtual disks of WSL and Docker are on Windows." };
  if (!validVhdxPath(path)) return { ok: false, error: "Not a virtual disk path KesherAI can use." };
  if (kind === "compact") {
    return {
      ok: true,
      steps: [
        { id: "quit-docker", he: "סגור את Docker Desktop ואת חלונות WSL הפתוחים (עבודה שלא נשמרה בהם תאבד)", en: "Quit Docker Desktop and the open WSL windows (unsaved work in them is lost)", runs: false },
        { id: "wsl-shutdown", he: "עצירת WSL", en: "Stop WSL", command: "wsl --shutdown", runs: true, approval: true },
        { id: "compact", he: "כיווץ הדיסק הווירטואלי (דורש הרשאת מנהל, אישור אחד של Windows). הקבצים בתוכו לא משתנים", en: "Compact the virtual disk (needs administrator rights, one Windows prompt). The files inside do not change", command: "diskpart: select vdisk … / attach vdisk readonly / compact vdisk / detach vdisk", runs: true, approval: true },
        { id: "restart", he: "WSL מתעורר מעצמו בפעם הבאה שתפתח אותו", en: "WSL starts again by itself the next time you open it", runs: false },
      ],
    };
  }
  return {
    ok: true,
    steps: [
      { id: "free-target", he: "ודא שבכונן היעד יש מקום לפחות כגודל הדיסק הווירטואלי", en: "Make sure the target drive has room for at least the virtual disk's size", runs: false },
      { id: "wsl-shutdown", he: "עצור את WSL", en: "Stop WSL", command: "wsl --shutdown", runs: false },
      { id: "wsl-move", he: "העבר את ההפצה לכונן אחר. WSL מעתיק ואז מחליף, והדיסק הישן לא נמחק על ידי שלב כלשהו", en: "Move the distribution to another drive. WSL copies, then switches; no step deletes the old disk", command: "wsl --manage <distro> --move <D:\\WSL\\distro>", runs: false },
      { id: "older-wsl", he: "ב-WSL ישן שאין בו --move: ייצא (wsl --export), ייבא בשם חדש לכונן אחר (wsl --import), בדוק שהכול עובד, ורק אתה מחליט אם למחוק את הישן", en: "On an older WSL without --move: export (wsl --export), import under a new name on another drive (wsl --import), check it all works, and only you decide whether to remove the old one", command: "wsl --export <distro> <D:\\backup\\distro.tar>", runs: false },
      { id: "docker", he: "Docker Desktop: הגדרות > Resources > Advanced > Disk image location", en: "Docker Desktop: Settings > Resources > Advanced > Disk image location", runs: false },
    ],
  };
}

/**
 * The elevated script that compacts one virtual disk: stop WSL, then diskpart from a temporary script file made inside
 * the elevated process (removed at the end). Nothing is deleted except that temporary file. The path is checked again.
 *
 * @throws When the path is not valid.
 */
export function compactScript(path: string): string {
  if (!validVhdxPath(path)) throw new Error("Not a virtual disk path KesherAI can use.");
  return [
    "$ErrorActionPreference='Stop'",
    '& "$env:SystemRoot\\System32\\wsl.exe" --shutdown',
    "$f = Join-Path $env:TEMP ('kesher-compact-' + [guid]::NewGuid().ToString('N') + '.txt')",
    `Set-Content -LiteralPath $f -Encoding ASCII -Value @('select vdisk file="${path}"','attach vdisk readonly','compact vdisk','detach vdisk')`,
    "try { & \"$env:SystemRoot\\System32\\diskpart.exe\" /s $f; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } } finally { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }",
  ].join("\n");
}

/** What {@link runVhdxCompact} needs from outside. */
export interface VhdxDeps {
  e: DiskEnv;
  /** Runs a PowerShell script elevated and waits. */
  elevatedScript: (script: string) => Promise<void>;
  /** Size of the file now. */
  sizeOf: (path: string) => Promise<number>;
  /** Writes the ledger line. */
  note: (entry: { path: string; bytes: number }) => Promise<void>;
}

/**
 * Compacts one virtual disk, after the guards: Windows, a valid `.vhdx` path, and the person's approval to stop WSL.
 *
 * @param path - The disk (the server only passes one it found in the index).
 * @param approvedStopWsl - The person approved stopping WSL (and Docker's engine).
 * @param d - Where and with what.
 * @returns Bytes the file shrank by.
 * @throws When refused, or when the tool failed (the disk is left as it was: diskpart compacts or does nothing).
 */
export async function runVhdxCompact(path: string, approvedStopWsl: boolean, d: VhdxDeps): Promise<{ before: number; after: number; freed: number }> {
  const plan = vhdxPlan("compact", path, d.e);
  if (!plan.ok) throw new Error(plan.error);
  if (!approvedStopWsl) throw new Error("Needs the person's approval to stop WSL.");
  const before = await d.sizeOf(path);
  await d.elevatedScript(compactScript(path));
  const after = await d.sizeOf(path);
  const freed = Math.max(0, before - after);
  await d.note({ path, bytes: freed });
  return { before, after, freed };
}
