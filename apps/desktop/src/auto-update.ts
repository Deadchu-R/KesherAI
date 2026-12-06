/**
 * The automatic update check of an installed copy: now and then ask GitHub for a newer version and download it in
 * the background; the install hook then keeps it for the next restart (main.ts `updateDownloaded`).
 *
 * Shared by the window process (server inside it) and the server process (server-host.ts), so it has no Electron
 * import: the updater and the state come from the caller.
 */

/** The part of the core's updater the loop uses (core updates.ts). */
export interface AutoUpdater {
  status(): { running: boolean };
  check(): Promise<{ newCommits: Array<{ subject: string }>; latestVersion?: string }>;
  apply(): Promise<unknown>;
}

/** What the loop found, read by the install hook. */
export interface AutoUpdateState {
  /** True while the loop's own download runs: its install waits for a restart instead of running at once. */
  auto: boolean;
  /** The newest version seen. */
  latestSeen?: string;
  /** What is new in it (commit subjects). */
  notes: string[];
}

/**
 * One check: when a newer version is out, download it (and wait for the download).
 *
 * @param updater - The core's updater, or undefined while the server is not running.
 * @param state - Filled with what was found.
 * @param ready - Whether an update is already downloaded and waiting (nothing to do then).
 * @param sleep - Waits between progress checks (tests pass their own).
 */
export async function autoUpdateOnce(updater: AutoUpdater | undefined, state: AutoUpdateState, ready: () => boolean, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
  if (!updater || ready() || updater.status().running) return;
  try {
    const c = await updater.check();
    if (!c.newCommits.length) return;
    state.latestSeen = c.latestVersion;
    state.notes = c.newCommits.map((x) => x.subject);
    state.auto = true;
    await updater.apply();
    // The download runs in the background; wait for it, then the install hook keeps it for later.
    while (updater.status().running) await sleep(2000);
  } catch {
    // offline or GitHub busy: try again later
  } finally {
    state.auto = false;
  }
}

/**
 * Starts the loop: the first check a minute after start, then every four hours.
 *
 * @param updater - Gives the core's updater (undefined while the server is not running).
 * @param state - Shared with the install hook.
 * @param ready - Whether an update is already waiting.
 */
export function startAutoUpdate(updater: () => AutoUpdater | undefined, state: AutoUpdateState, ready: () => boolean): void {
  const run = () => void autoUpdateOnce(updater(), state, ready);
  setTimeout(run, 60_000);
  setInterval(run, 4 * 60 * 60_000);
}
