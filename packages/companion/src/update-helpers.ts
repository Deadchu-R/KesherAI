/**
 * The pure update helpers that KesherAI's own update (core/src/updates.ts) and Kesher Companion's update
 * (companion/src/updater.ts) both use: version order, the free-space guard and the release feed's checksum.
 *
 * This file imports nothing, because the Companion runs with Node's own modules only and ships its own flat `dist`.
 * It is the one source: the Companion's `src/update-helpers.ts` is a byte-for-byte copy made by
 * `node tools/sync-companion-helpers.mjs` (run by the Companion's build) and a test fails when the copy differs.
 */

/** A message in both languages. */
export interface UpdateSay {
  en: string;
  he: string;
}

/** Below this much free space an update does not start: the download, the unpacking and the old copy need room. */
export const MIN_INSTALL_FREE = 5 * 1024 ** 3;
/** The least free space when the temp janitor ran first (it frees what it can before the check). */
export const MIN_INSTALL_FREE_AFTER_CLEANUP = 3 * 1024 ** 3;

/**
 * Compares two versions like `0.4.1` and `0.10.0`.
 *
 * @param a - One version (a leading `v` is allowed).
 * @param b - The other version.
 * @returns Positive when `a` is newer, negative when `b` is, 0 when they are the same.
 */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.replace(/^v/, "").split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/**
 * The message when a drive an update needs is too full, or undefined when there is room. A cut-off install on a full
 * drive left KesherAI broken on the PC (2026-12, 0.6.544), so an update refuses to start instead.
 *
 * @param freeBytes - The free space on the fullest of the drives the update uses.
 * @param min - The least free space allowed (default {@link MIN_INSTALL_FREE}).
 * @returns The message in English and Hebrew, or undefined.
 */
export function installSpaceError(freeBytes: number, min = MIN_INSTALL_FREE): UpdateSay | undefined {
  if (!Number.isFinite(freeBytes) || freeBytes >= min) return undefined;
  const gb = (freeBytes / 1024 ** 3).toFixed(1);
  const need = (min / 1024 ** 3).toFixed(0);
  return {
    en: `Not enough free space to update: ${gb} GB free, at least ${need} GB is needed. Free some space (PC Health shows what is big), then try again.`,
    he: `אין מספיק מקום פנוי לעדכון: ${gb} GB פנויים, צריך לפחות ${need} GB. פנו מקום (בריאות המחשב מראה מה גדול) ונסו שוב.`,
  };
}

/**
 * The sha512 (base64) the update feed (latest.yml) gives for one file.
 *
 * @param yml - The feed's text.
 * @param name - The installer's file name.
 * @returns The checksum, or undefined when the feed does not list that file.
 */
export function expectedSha512(yml: string, name: string): string | undefined {
  const lines = yml.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const url = /^\s*-?\s*url:\s*['"]?([^'"\s]+)/.exec(lines[i]!)?.[1];
    if (url !== name) continue;
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
      const sha = /^\s*sha512:\s*['"]?([A-Za-z0-9+/=]+)/.exec(lines[j]!)?.[1];
      if (sha) return sha;
    }
  }
  const path = /^path:\s*['"]?([^'"\s]+)/m.exec(yml)?.[1];
  return path === name ? /^sha512:\s*['"]?([A-Za-z0-9+/=]+)/m.exec(yml)?.[1] : undefined;
}
