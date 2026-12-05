/**
 * Updates KesherAI without KesherAI: reads the release feed (latest.yml, the file the installer build publishes next
 * to the installer; not limited like GitHub's API), makes room, downloads the installer, checks its sha512, closes
 * KesherAI, runs the installer and starts the Companion again behind it.
 *
 * The small pure helpers (compareVersions, installSpaceError, expectedSha512 and the 5 GB / 3 GB numbers) are the ones
 * KesherAI's own update uses: one source, packages/shared/src/update-helpers.ts. The Companion has to run with nothing
 * but Node's own modules, so it cannot import @kesher/shared; `src/update-helpers.ts` here is a byte-for-byte copy
 * made by `node tools/sync-companion-helpers.mjs` (run by this package's build), and updater.test.ts fails when it differs.
 */
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { CommandResult, Say, UpdatePhase } from "./types.js";
import { compareVersions, expectedSha512, installSpaceError, MIN_INSTALL_FREE, MIN_INSTALL_FREE_AFTER_CLEANUP } from "./update-helpers.js";

export { compareVersions, expectedSha512, installSpaceError, MIN_INSTALL_FREE, MIN_INSTALL_FREE_AFTER_CLEANUP };

/**
 * Whether the Companion's own files were replaced by a newer release while it runs (an update's installer copied the
 * new ones over the old, and the process still holds the old code). It then starts itself again.
 *
 * @param loaded - The version this process started with.
 * @param onDisk - The version in the Companion's package.json now ("0.0.0" when it cannot be read: no restart).
 */
export function companionFilesChanged(loaded: string, onDisk: string): boolean {
  return compareVersions(onDisk, loaded) > 0;
}

/** The Windows installer in a list of file names (the Setup .exe). */
export function windowsInstaller(names: string[]): string | undefined {
  return names.find((n) => /setup.*\.exe$/i.test(n)) ?? names.find((n) => /\.exe$/i.test(n));
}

/** What the release feed says about the newest version. */
export interface Latest {
  version: string;
  file: string;
  sha512: string;
}

/**
 * Reads the newest version from the feed text.
 *
 * @param yml - The text of latest.yml.
 * @returns The version, the installer's file name and its sha512, or undefined when the feed has no usable installer.
 */
export function parseLatest(yml: string): Latest | undefined {
  const version = /^version:\s*['"]?([^'"\s]+)/m.exec(yml)?.[1];
  const names = [...yml.matchAll(/^\s*-?\s*url:\s*['"]?([^'"\s]+)/gm)].map((m) => m[1]!);
  const path = /^path:\s*['"]?([^'"\s]+)/m.exec(yml)?.[1];
  const file = windowsInstaller([...new Set([...names, ...(path ? [path] : [])])]);
  const sha512 = file ? expectedSha512(yml, file) : undefined;
  // Only plain file names: a feed must not be able to point the download or the run at another place.
  if (!version || !file || !sha512 || file !== basename(file) || /[\\/:]/.test(file)) return undefined;
  return { version, file, sha512 };
}

/**
 * Where the installer goes: the same KesherAI folder inside the temp folder the in-app update uses, emptied of older
 * installers first (so the Companion and the app never leave two copies of 130 MB).
 */
export async function installerPath(name: string, root: string): Promise<string> {
  const dir = join(root, "kesher-installer");
  const keep = basename(name);
  await mkdir(dir, { recursive: true });
  for (const f of await readdir(dir).catch(() => [] as string[])) if (f !== keep) await rm(join(dir, f), { recursive: true, force: true }).catch(() => undefined);
  return join(dir, keep);
}

/** What the update needs from the computer (tests give their own). */
export interface UpdateEnv {
  repo: string;
  /** The temp folder. */
  tmp: string;
  /** The version that runs now (KesherAI's own, or the Companion's when KesherAI is closed). */
  currentVersion: () => Promise<string>;
  fetch: typeof fetch;
  /** Free bytes on the drive of a folder. */
  free: (folder: string) => Promise<number>;
  /** Deletes what KesherAI itself left in the temp folder, quiet for 10 minutes (the app's janitor, when it can be run). */
  janitor?: () => Promise<unknown>;
  stopApp: () => Promise<void>;
  /** Runs the installer silently, then the Companion's launcher again (the installer closes this Companion). */
  runInstaller: (file: string) => Promise<void>;
  setPhase: (phase: UpdatePhase, extra?: { latest?: string; available?: boolean; error?: Say }) => void;
}

const fail = (env: UpdateEnv, say: Say): CommandResult => {
  env.setPhase("error", { error: say });
  return { ok: false, say };
};

/**
 * Checks for a newer version and installs it.
 *
 * @param env - What the update needs.
 * @returns Done (the installer started), up to date, or why not.
 */
export async function updateKesher(env: UpdateEnv): Promise<CommandResult> {
  env.setPhase("checking");
  const base = `https://github.com/${env.repo}/releases/latest/download`;
  let latest: Latest | undefined;
  try {
    const res = await env.fetch(`${base}/latest.yml`, { headers: { "user-agent": "KesherAI-Companion" }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return fail(env, { en: `The update feed is not available right now (${res.status}).`, he: `קובץ העדכונים לא זמין כרגע (${res.status}).` });
    latest = parseLatest(await res.text());
  } catch {
    return fail(env, { en: "GitHub could not be reached; check the internet and try again.", he: "לא ניתן להגיע ל-GitHub; בדקו את האינטרנט ונסו שוב." });
  }
  if (!latest) return fail(env, { en: "The update feed has no installer for Windows.", he: "בקובץ העדכונים אין מתקין ל-Windows." });
  const current = await env.currentVersion();
  if (compareVersions(latest.version, current) <= 0) {
    env.setPhase("idle", { latest: latest.version, available: false });
    return { ok: true, say: { en: `KesherAI is up to date (${current}).`, he: `KesherAI מעודכן (${current}).` } };
  }
  // Room first: a cut-off install on a full drive once left KesherAI broken (0.6.544).
  const measure = async () => Math.min(await env.free(env.tmp).catch(() => Infinity));
  let left = await measure();
  if (installSpaceError(left)) {
    await env.janitor?.().catch(() => undefined);
    left = await measure();
    const msg = installSpaceError(left, env.janitor ? MIN_INSTALL_FREE_AFTER_CLEANUP : MIN_INSTALL_FREE);
    if (msg) return fail(env, msg);
  }
  env.setPhase("downloading", { latest: latest.version, available: true });
  const file = await installerPath(latest.file, env.tmp);
  try {
    const res = await env.fetch(`${base}/${encodeURIComponent(latest.file)}`, { headers: { "user-agent": "KesherAI-Companion" }, signal: AbortSignal.timeout(15 * 60_000) });
    if (!res.ok || !res.body) return fail(env, { en: `The installer could not be downloaded (${res.status}).`, he: `לא ניתן להוריד את המתקין (${res.status}).` });
    const hash = createHash("sha512");
    const out = createWriteStream(file);
    const body = Readable.fromWeb(res.body as never);
    body.on("data", (chunk: Buffer) => hash.update(chunk));
    await pipeline(body, out);
    if (hash.digest("base64") !== latest.sha512) {
      await rm(file, { force: true });
      return fail(env, { en: "The downloaded installer did not match its checksum: not installed.", he: "המתקין שהורד לא תאם את סכום הביקורת שלו: לא הותקן." });
    }
  } catch (err) {
    await rm(file, { force: true }).catch(() => undefined);
    return fail(env, { en: `The download failed: ${(err as Error).message}`, he: `ההורדה נכשלה: ${(err as Error).message}` });
  }
  env.setPhase("installing", { latest: latest.version, available: true });
  await env.stopApp();
  await env.runInstaller(file);
  return { ok: true, say: { en: `Installing KesherAI ${latest.version}; it opens by itself when done.`, he: `מתקין את KesherAI ${latest.version}; הוא ייפתח לבד בסיום.` } };
}
