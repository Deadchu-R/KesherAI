/**
 * Leftover detection for the OS temp folder, shared by the test preload (test-tmp.mjs), the CI step
 * (check-temp-leaks.mjs) and the agents' post-task "check". Only KesherAI-looking names count (`kesher-…`, the old test
 * data folders `worker-XXXXXX` / `main-XXXXXX`, release installers): other programs make their own temp files, and a test
 * run's own `kesher-test-<pid>-…` folder is the one place a test may write (it is deleted when the process ends).
 */
import { readdirSync } from "node:fs";

/** KesherAI's release installers, loose in temp. */
const INSTALLER = /^KesherAI[- ](Setup[- ])?\d+\.\d+\.\d+/i;

/**
 * Whether a top-level temp name looks like something KesherAI (or one of its tests) made.
 *
 * @param {string} name
 * @returns {boolean}
 */
export function isKesherLooking(name) {
  return /^kesher-/i.test(name) || /^(worker|main)-[A-Za-z0-9]{6}(\.key)?$/.test(name) || INSTALLER.test(name);
}

/**
 * Names in `after` that are new, KesherAI-looking and not a test run's own folder (`kesher-test-…`).
 *
 * @param {Iterable<string>} before - The names before the run.
 * @param {Iterable<string>} after - The names after.
 * @returns {string[]} The leaked names, sorted.
 */
export function leakedNames(before, after) {
  const was = new Set(before);
  return [...after].filter((n) => !was.has(n) && isKesherLooking(n) && !/^kesher-test-/.test(n)).sort();
}

/**
 * The top-level names of a folder (empty when it cannot be read).
 *
 * @param {string} dir
 * @returns {string[]}
 */
export function listNames(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}
