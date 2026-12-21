import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { join } from "node:path";

/** A tracked game: its process name and the folder holding its save files. */
export interface GameSaveProfile {
  id: string;
  name: string;
  /** Executable name to watch, e.g. "game.exe". */
  processName: string;
  /** Folder with the save files (read only; never written to). */
  saveDir: string;
  /** How many snapshots to keep (rolling). */
  keep: number;
}

/** What is recorded next to every snapshot. */
export interface SnapshotManifest {
  profileId: string;
  createdAt: string;
  sha256: string;
  fileCount: number;
}

/** SHA-256 over the sorted relative paths and contents of every file under `dir`. */
export async function hashFolder(dir: string): Promise<{ sha256: string; fileCount: number }> {
  const files: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) await walk(r);
      else if (e.isFile()) files.push(r);
    }
  };
  await walk("");
  files.sort();
  const h = createHash("sha256");
  for (const f of files) {
    h.update(f + "\0");
    h.update(await readFile(join(dir, f)));
    h.update("\0");
  }
  return { sha256: h.digest("hex"), fileCount: files.length };
}

/** Profiles (JSON file) and snapshots (one folder per snapshot) under `root`. */
export class GameSaveStore {
  /** `root` is the folder where profiles and snapshots live. */
  constructor(private readonly root: string) {}

  /** Path of the profiles JSON file. */
  private get profilesFile(): string {
    return join(this.root, "profiles.json");
  }

  /** Reads the saved profiles (empty when none). */
  async listProfiles(): Promise<GameSaveProfile[]> {
    try {
      const data = JSON.parse(await readFile(this.profilesFile, "utf8")) as unknown;
      return Array.isArray(data) ? (data as GameSaveProfile[]) : [];
    } catch {
      return [];
    }
  }

  /** Adds or replaces a profile by id. */
  async saveProfile(p: Omit<GameSaveProfile, "keep"> & { keep?: number }): Promise<GameSaveProfile> {
    if (!/^[\w-]+$/.test(p.id)) throw new Error("bad profile id");
    const profile: GameSaveProfile = { ...p, keep: Math.max(1, Math.floor(p.keep ?? 5)) };
    const rest = (await this.listProfiles()).filter((x) => x.id !== p.id);
    await mkdir(this.root, { recursive: true });
    await writeFile(this.profilesFile, JSON.stringify([...rest, profile], null, 2));
    return profile;
  }

  /** Manifests of a profile's snapshots, oldest first. */
  async listSnapshots(profileId: string): Promise<SnapshotManifest[]> {
    const dir = join(this.root, "snapshots", profileId);
    let names: string[] = [];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    const out: SnapshotManifest[] = [];
    for (const n of names.sort()) {
      try {
        out.push(JSON.parse(await readFile(join(dir, n, "manifest.json"), "utf8")) as SnapshotManifest);
      } catch {
        /* half-written snapshot: ignored */
      }
    }
    return out;
  }

  /** Copies the save folder, records its SHA-256, then drops the oldest snapshots beyond `keep`. */
  async snapshot(profile: GameSaveProfile, now = new Date()): Promise<SnapshotManifest> {
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const dest = join(this.root, "snapshots", profile.id, stamp);
    let manifest: SnapshotManifest;
    try {
      await cp(profile.saveDir, join(dest, "files"), { recursive: true });
      // Hash the copy, not the live folder, so the hash matches what was stored.
      const { sha256, fileCount } = await hashFolder(join(dest, "files"));
      manifest = { profileId: profile.id, createdAt: now.toISOString(), sha256, fileCount };
      await writeFile(join(dest, "manifest.json"), JSON.stringify(manifest, null, 2));
    } catch (e) {
      // Never leave a half-written snapshot that would count against the rolling limit.
      await rm(dest, { recursive: true, force: true });
      throw e;
    }
    const names = (await readdir(join(this.root, "snapshots", profile.id))).sort();
    for (const old of names.slice(0, Math.max(0, names.length - profile.keep))) {
      await rm(join(this.root, "snapshots", profile.id, old), { recursive: true, force: true });
    }
    return manifest;
  }
}

/**
 * Polls the running process names; when a tracked game goes from running to gone it waits
 * `settleMs` (the game may still be flushing saves), and snapshots only if it did not start again.
 */
export class GameExitWatcher {
  private running = new Set<string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private poll: ReturnType<typeof setInterval> | null = null;

  /** Creates a watcher; `listProcesses` returns the names of running processes. */
  constructor(
    private readonly store: GameSaveStore,
    private readonly listProcesses: () => Promise<string[]>,
    private readonly opts: { settleMs?: number; pollMs?: number; onSnapshot?: (m: SnapshotManifest) => void; onError?: (e: unknown) => void } = {},
  ) {}

  /** One poll step (exported for tests). */
  async tick(): Promise<void> {
    const names = new Set((await this.listProcesses()).map((n) => n.toLowerCase()));
    for (const p of await this.store.listProfiles()) {
      const up = names.has(p.processName.toLowerCase());
      if (up) {
        this.running.add(p.id);
        const t = this.timers.get(p.id);
        if (t) {
          clearTimeout(t);
          this.timers.delete(p.id);
        }
      } else if (this.running.delete(p.id)) {
        this.timers.set(
          p.id,
          setTimeout(() => {
            this.timers.delete(p.id);
            this.store.snapshot(p).then((m) => this.opts.onSnapshot?.(m), (e) => this.opts.onError?.(e));
          }, this.opts.settleMs ?? 10_000),
        );
      }
    }
  }

  /** Starts polling. */
  start(): void {
    if (this.poll) return;
    this.poll = setInterval(() => void this.tick().catch((e) => this.opts.onError?.(e)), this.opts.pollMs ?? 5_000);
  }

  /** Stops polling and cancels pending snapshots. */
  stop(): void {
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}

/** Names of the running processes (Windows: tasklist; elsewhere: ps). Read only. */
export function listRunningProcesses(): Promise<string[]> {
  const win = process.platform === "win32";
  const cmd = win ? "tasklist" : "ps";
  const args = win ? ["/fo", "csv", "/nh"] : ["-A", "-o", "comm="];
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
      if (err) return reject(err);
      const lines = out.split(/\r?\n/).filter(Boolean);
      resolve(win ? lines.map((l) => (l.split('","')[0] ?? "").replace(/^"/, "")) : lines.map((l) => (l.trim().split("/").pop() ?? "")));
    });
  });
}

/** True if `dir` exists and is a folder. */
export async function isFolder(dir: string): Promise<boolean> {
  return stat(dir).then((s) => s.isDirectory(), () => false);
}
