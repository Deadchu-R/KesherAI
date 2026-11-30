/**
 * Updates without GitHub: a computer serves the installer it has (one it built,
 * or the one it last downloaded and checked) to the user's other computers, in
 * the same shape as electron-builder's "generic" feed: `latest.yml` (version,
 * file names, sizes, sha512) plus the files it names. The other computers read
 * it through the device link (with that computer's token) and check the sha512
 * as they do for GitHub.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

/** The feed file for a system. */
export function feedName(platform = process.platform): string {
  return platform === "darwin" ? "latest-mac.yml" : platform === "linux" ? "latest-linux.yml" : "latest.yml";
}

/** One feed, read. */
export interface Feed {
  version: string;
  files: Array<{ name: string; size: number; sha512?: string }>;
}

/**
 * Reads an electron-builder feed (`latest.yml`).
 * @param yml - The feed's text.
 * @returns Its version and files, or undefined when it is not a feed.
 */
export function parseFeed(yml: string): Feed | undefined {
  const version = /^version:\s*['"]?([^'"\s]+)/m.exec(yml)?.[1];
  if (!version) return undefined;
  const files: Feed["files"] = [];
  // Each "- url:" starts a file; its sha512 and size follow until the next one.
  for (const block of yml.split(/^\s*-\s+url:/m).slice(1)) {
    const name = /^\s*['"]?([^'"\s]+)/.exec(block)?.[1];
    if (!name) continue;
    const sha512 = /^\s*sha512:\s*['"]?([^'"\s]+)/m.exec(block)?.[1];
    const size = Number(/^\s*size:\s*(\d+)/m.exec(block)?.[1] ?? 0);
    files.push({ name, size, ...(sha512 ? { sha512 } : {}) });
  }
  return { version, files };
}

/** A file name a feed may serve: a plain name, no folders. */
export function safeFeedFile(name: string): boolean {
  return /^[\w][\w .+-]{0,200}$/.test(name) && !name.includes("..") && basename(name) === name;
}

/**
 * The folder with the newest complete feed: its feed file and every file it names are there.
 * @param folders - Folders that may hold a feed (this computer's copy, a build's output).
 * @param platform - The system the feed is for.
 */
export function newestFeed(folders: string[], compare: (a: string, b: string) => number, platform = process.platform): { folder: string; feed: Feed } | undefined {
  let best: { folder: string; feed: Feed } | undefined;
  for (const folder of folders) {
    const path = join(folder, feedName(platform));
    if (!existsSync(path)) continue;
    let feed: Feed | undefined;
    try {
      feed = parseFeed(readFileSync(path, "utf8"));
    } catch {
      continue;
    }
    if (!feed || !feed.files.length || !feed.files.every((f) => safeFeedFile(f.name) && existsSync(join(folder, f.name)))) continue;
    if (!best || compare(feed.version, best.feed.version) > 0) best = { folder, feed };
  }
  return best;
}

/**
 * Keeps a checked installer and its feed, so this computer can pass them on. Older files are removed.
 * @param dir - The folder kept for this.
 * @param installer - The installer, already checked against the feed's sha512.
 * @param yml - The feed it came with.
 */
export async function keepForFeed(dir: string, installer: string, yml: string, platform = process.platform): Promise<void> {
  const feed = parseFeed(yml);
  if (!feed || !feed.files.some((f) => f.name === basename(installer))) return;
  await mkdir(dir, { recursive: true });
  for (const f of await readdir(dir)) if (f !== basename(installer)) await rm(join(dir, f), { force: true });
  await copyFile(installer, join(dir, basename(installer)));
  // Only the installer it has: the feed lists just that file.
  const own = feed.files.filter((f) => f.name === basename(installer));
  await writeFile(join(dir, feedName(platform)), `version: ${feed.version}\nfiles:\n${own.map((f) => `  - url: ${f.name}\n${f.sha512 ? `    sha512: ${f.sha512}\n` : ""}    size: ${f.size}\n`).join("")}`);
}

/**
 * Keeps the installer of the version that runs now (it is in the feed folder from its own update) in a folder of its
 * own, before the feed folder is replaced by the new one: the update guard (update-guard.ts) runs it again when the new
 * version fails its self-check. Only one previous installer is kept.
 *
 * @param feedDir - The feed folder (this computer's copy of the last installer).
 * @param prevDir - Where the previous installer is kept.
 * @param running - The version that runs now.
 * @param platform - The system the feed is for.
 * @returns Whether an installer was kept.
 */
export async function keepPrevious(feedDir: string, prevDir: string, running: string, platform = process.platform): Promise<boolean> {
  const feed = parseFeed(await readFile(join(feedDir, feedName(platform)), "utf8").catch(() => ""));
  const file = feed?.version === running ? feed.files.find((f) => safeFeedFile(f.name) && existsSync(join(feedDir, f.name))) : undefined;
  if (!feed || !file) return false;
  await mkdir(prevDir, { recursive: true });
  for (const f of await readdir(prevDir)) if (f !== file.name) await rm(join(prevDir, f), { force: true });
  await copyFile(join(feedDir, file.name), join(prevDir, file.name));
  // The feed's sha512 goes with it: the rollback runs the file only when it still matches (security scan 30.11).
  await writeFile(join(prevDir, "previous.json"), JSON.stringify({ version: feed.version, name: file.name, ...(file.sha512 ? { sha512: file.sha512 } : {}) }));
  return true;
}

/** The sha512 of a file, base64 (as electron-builder's feeds write it), read in pieces. */
async function sha512Of(file: string): Promise<string> {
  const h = createHash("sha512");
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest("base64");
}

/**
 * The previous installer kept by {@link keepPrevious}.
 *
 * @param prevDir - Where it is kept.
 * @returns Its version and full path, or undefined when none is kept (or it no longer matches its sha512).
 */
export async function readPrevious(prevDir: string): Promise<{ version: string; file: string } | undefined> {
  try {
    const p = JSON.parse(await readFile(join(prevDir, "previous.json"), "utf8")) as { version?: unknown; name?: unknown; sha512?: unknown };
    if (typeof p.version !== "string" || typeof p.name !== "string" || !safeFeedFile(p.name)) return undefined;
    const file = join(prevDir, p.name);
    if (!existsSync(file)) return undefined;
    // A kept installer that no longer matches its release's fingerprint is never run (copies kept before 30.11 have none).
    if (typeof p.sha512 === "string" && (await sha512Of(file)) !== p.sha512) return undefined;
    return { version: p.version, file };
  } catch {
    return undefined;
  }
}

/**
 * Reads a single HTTP range (`bytes=a-b`, `bytes=a-`).
 * @param header - The Range header.
 * @param size - The file's size.
 * @returns The first and last byte, or undefined for a missing or unusable range.
 */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | undefined {
  const m = /^bytes=(\d+)-(\d*)$/.exec(header ?? "");
  if (!m) return undefined;
  const start = Number(m[1]);
  const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start <= end && start < size ? { start, end } : undefined;
}
