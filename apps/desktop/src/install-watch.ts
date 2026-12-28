/**
 * The installer watchdog's desktop half. The updater (core updates.ts) watches an installer only while this app still
 * runs, so two failures were silent: an installer kept for later (the automatic update; run by "Restart and update" or
 * on quit) that did not install, and a silent install that closed the app and never started it again.
 *
 * - {@link markInstallStarted} leaves a note in the data folder; the next start reads it (core update-guard.ts) and
 *   tells the person when the old version still runs.
 * - {@link startInstallWatch} leaves a small script waiting outside the app (Windows Script Host, part of Windows): when
 *   no KesherAI came back, it shows a message box.
 *
 * No Electron here, so it is tested on its own.
 */
import { copyFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

/** The note's file name in the data folder (core update-guard.ts reads and removes it). */
export const INSTALL_MARK = "install-started.json";
/** How long after the installer started the script looks for the app (a silent install takes a minute or two). */
export const WATCH_AFTER_SEC = 8 * 60;

/**
 * The version an installer brings: from its file name ("KesherAI-Setup-0.6.2.exe"), else the fallback.
 *
 * @param file - The installer.
 * @param fallback - The newest version the update check saw.
 */
export function installerVersion(file: string, fallback?: string): string | undefined {
  return /(\d+\.\d+\.\d+)/.exec(basename(file))?.[1] ?? fallback;
}

/**
 * Called just before an installer starts (synchronous: the app may be closing).
 *
 * @param root - KesherAI's data folder.
 * @param from - The version that runs now.
 * @param to - The version being installed (unknown: nothing is written).
 * @param now - The time (tests pass their own).
 * @returns Whether the note was written.
 */
export function markInstallStarted(root: string, from: string, to: string | undefined, now: number = Date.now()): boolean {
  if (!to) return false;
  try {
    writeFileSync(join(root, INSTALL_MARK), JSON.stringify({ from, to, at: now }));
    return true;
  } catch {
    return false;
  }
}

/** Removes the note of {@link markInstallStarted}, when the installer did not start and that was already told. */
export function clearInstallStarted(root: string): void {
  try {
    rmSync(join(root, INSTALL_MARK), { force: true });
  } catch {
    // The next start tells it once more.
  }
}

/**
 * Starts the waiting script, from a copy in the data folder (the installer replaces the app's own files). Call after
 * {@link markInstallStarted}: the script stays quiet once the note is gone.
 *
 * @param p - The data folder, the app's resources folder, the language, and how to start a detached program.
 * @returns Whether the script was started.
 */
export function startInstallWatch(p: { root: string; resources: string; he: boolean; spawn: (command: string, args: string[]) => void }): boolean {
  const source = join(p.resources, "kesher-install-watch.vbs");
  if (!existsSync(source)) return false;
  try {
    const script = join(p.root, "kesher-install-watch.vbs");
    copyFileSync(source, script);
    const message = p.he
      ? "העדכון של KesherAI לא הסתיים: התוכנה לא עלתה מחדש. פתחו את KesherAI מתפריט התחל. אם היא לא נפתחת, הורידו את ההתקנה האחרונה מ-https://github.com/Deadchu-R/KesherAI/releases/latest"
      : "The KesherAI update did not finish: the app did not start again. Open KesherAI from the Start menu. If it does not open, download the latest installer from https://github.com/Deadchu-R/KesherAI/releases/latest";
    p.spawn("wscript.exe", [script, join(p.root, INSTALL_MARK), String(WATCH_AFTER_SEC), "KesherAI", message]);
    return true;
  } catch {
    return false;
  }
}
