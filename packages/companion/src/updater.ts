/**
 * Updates KesherAI without KesherAI: reads the release feed (latest.yml, the file the installer build publishes next
 * to the installer; not limited like GitHub's API), makes room, downloads the installer, checks its sha512, closes
 * KesherAI, runs the installer and starts the Companion again behind it.
 *
 * The small pure helpers here (compareVersions, installSpaceError, expectedSha512, installerFor) are copies of the ones
 * in packages/core/src/updates.ts: the Companion has to run with nothing but Node's own modules, so it cannot import
 * KesherAI's core. updater.test.ts runs both side by side so a change in one that is missing in the other fails the
 * tests. The numbers (5 GB, 3 GB) are the same ones the in-app update uses.
 */
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { CommandResult, Say, UpdatePhase } from "./types.js";

/** Below this much free space an update does not start (the download, the unpacking and the old copy need room). */
export const MIN_INSTALL_FREE = 5 * 1024 ** 3;
/** The least free space after the temp cleanup has run. */
export const MIN_INSTALL_FREE_AFTER_CLEANUP = 3 * 1024 ** 3;

/** Compares two versions like `0.4.1` and `0.10.0`: positive when `a` is newer. */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.replace(/^v/, "").split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** The message when a drive is too full to update, or undefined when there is room. */
export function installSpaceError(freeBytes: number, min = MIN_INSTALL_FREE): Say | undefined {
  if (!Number.isFinite(freeBytes) || freeBytes >= min) return undefined;
  const gb = (freeBytes / 1024 ** 3).toFixed(1);
  const need = (min / 1024 ** 3).toFixed(0);
  return {
    en: `Not enough free space to update: ${gb} GB free, at least ${need} GB is needed. Free some space (PC Health shows what is big), then try again.`,
    he: `אין מספיק מקום פנוי לעדכון: ${gb} GB פנויים, צריך לפחות ${need} GB. פנו מקום (בריאות המחשב מראה מה גדול) ונסו שוב.`,
  };
}

/** The sha512 (base64) the update feed gives for one file. */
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
