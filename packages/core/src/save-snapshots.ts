/**
 * Game-save snapshots kept in Google Drive (research "How game-save backup tools (Ludusavi, …)", 2026-12-12).
 *
 * When a watched game exits, its save folder is packed into one bundle (`.ksnap`) with a SHA-256 of every file and
 * of the whole bundle. The bundle is kept on this computer and queued for upload to Drive; when the upload fails
 * (offline, Drive not connected, Google busy) it stays in the queue and is tried again later with a growing wait.
 * A restore checks the bundle's and every file's hash first, and warns before it overwrites saves that changed after
 * the snapshot and were never backed up (timestamp + content-hash check), or when a newer snapshot exists.
 */
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { replaceFile, uniqueTmp } from "./replace-file.js";

/** A save folder file inside a snapshot. */
export interface SnapshotFile {
  /** Path inside the save folder, with `/`. */
  rel: string;
  size: number;
  sha256: string;
  /** Last change (ms since 1970). */
  mtime: number;
}

/** Why a snapshot was taken. */
export type SnapshotReason = "exit" | "manual" | "pre-restore";

/** One snapshot of one game's save folder. */
export interface SaveSnapshot {
  id: string;
  game: string;
  /** The save folder it was taken from (and is restored to). */
  folder: string;
  createdAt: string;
  reason: SnapshotReason;
  /** The newest file time in the folder when it was taken. */
  newestMtime: number;
  /** Bundle size in bytes. */
  bytes: number;
  /** SHA-256 of the whole bundle (checked before a restore). */
  sha256: string;
  /** SHA-256 of the files' names and hashes (equal content gives an equal hash). */
  contentHash: string;
  files: number;
  /** Drive file id once uploaded. */
  driveId?: string;
  uploadedAt?: string;
}

/** A snapshot waiting for its upload. */
export interface QueuedUpload {
  id: string;
  tries: number;
  /** Not tried before this time (ms). */
  nextAt: number;
  lastError?: string;
}

/** A game whose save folder is watched. */
export interface WatchedGame {
  name: string;
  /** The game's process file name, e.g. `Game.exe` (its exit triggers a snapshot). */
  exe?: string;
  /** The save folder. */
  folder: string;
}

/** A warning before a restore. */
export interface RestoreConflict {
  kind: "newer-local" | "newer-snapshot" | "same-content";
  message: string;
}

/** The answer of {@link SaveSnapshots.restore}. */
export interface RestoreResult {
  restored: boolean;
  /** Files written. */
  files: number;
  conflicts: RestoreConflict[];
  /** The snapshot of the folder taken just before the restore (undo). */
  backupId?: string;
}

/** Where bundles go in the cloud (Google Drive; tests give their own). */
export interface SnapshotCloud {
  readonly connected: boolean;
  /** Uploads a bundle file; returns its cloud id. */
  upload(path: string, name: string): Promise<string>;
  /** Downloads a bundle by its cloud id. */
  download(id: string): Promise<Buffer>;
}

/** The shape of GoogleDrive this module uses. */
export interface DriveLike {
  readonly connected: boolean;
  folder(): Promise<string>;
  ensureFolder(name: string, fresh?: boolean, parent?: string): Promise<string>;
  uploadFile(path: string, folderId: string, onProgress?: (sent: number, total: number) => void, name?: string): Promise<{ id: string }>;
  raw(url: string): Promise<Response>;
  base(service: "drive"): string;
}

/**
 * Google Drive as a {@link SnapshotCloud}: bundles go to `KesherAI/Save snapshots`.
 *
 * @param drive - The signed-in Google Drive.
 */
export function driveSnapshotCloud(drive: DriveLike): SnapshotCloud {
  let folderId: string | undefined;
  return {
    get connected() {
      return drive.connected;
    },
    async upload(path, name) {
      folderId ??= await drive.ensureFolder("Save snapshots", false, await drive.folder());
      return (await drive.uploadFile(path, folderId, undefined, name)).id;
    },
    async download(id) {
      const res = await drive.raw(`${drive.base("drive")}/files/${encodeURIComponent(id)}?alt=media`);
      return Buffer.from(await res.arrayBuffer());
    },
  };
}

const MAGIC = Buffer.from("KSNAP1\n");
/** Save folders larger than this are not packed (a restore reads the bundle in memory). */
export const MAX_SNAPSHOT_BYTES = 512 * 1024 * 1024;
const MAX_FILES = 20_000;
/** Snapshots kept per game on this computer (older ones stay in Drive). */
export const KEEP_PER_GAME = 20;
/** Waits between upload tries: 1 min, doubled each time, at most 30 min. */
export function retryDelay(tries: number): number {
  return Math.min(30 * 60_000, 60_000 * 2 ** Math.max(0, tries - 1));
}

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const safeName = (s: string) => s.replace(/[^\w.-]+/g, "_").slice(0, 60) || "game";

/** The hash of a folder's content (names and file hashes, sorted). */
export function contentHashOf(files: Array<Pick<SnapshotFile, "rel" | "sha256">>): string {
  return sha([...files].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)).map((f) => `${f.rel}\0${f.sha256}`).join("\n"));
}

/**
 * Reads every file of a save folder (no links), with its hash.
 *
 * @param folder - The save folder.
 * @returns The files and their bytes.
 * @throws Error when the folder is too big.
 */
export async function readSaveFolder(folder: string): Promise<Array<SnapshotFile & { data: Buffer }>> {
  const out: Array<SnapshotFile & { data: Buffer }> = [];
  let total = 0;
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const abs = join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) await walk(abs);
      else if (e.isFile()) {
        if (out.length >= MAX_FILES) throw new Error(`The save folder has more than ${MAX_FILES} files.`);
        const st = await lstat(abs);
        total += st.size;
        if (total > MAX_SNAPSHOT_BYTES) throw new Error("The save folder is larger than 512 MB.");
        const data = await readFile(abs);
        out.push({ rel: relative(folder, abs).split(sep).join("/"), size: data.length, sha256: sha(data), mtime: Math.floor(st.mtimeMs), data });
      }
    }
  };
  if (existsSync(folder)) await walk(folder);
  return out;
}

/**
 * Packs files into one bundle: the magic line, a 4-byte header length, the header (JSON) and the files' bytes.
 *
 * @param header - Game, folder and time.
 * @param files - The files (from {@link readSaveFolder}).
 */
export function packBundle(header: { game: string; folder: string; createdAt: string }, files: Array<SnapshotFile & { data: Buffer }>): Buffer {
  const head = Buffer.from(JSON.stringify({ ...header, files: files.map(({ data: _d, ...f }) => f) }));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(head.length);
  return Buffer.concat([MAGIC, len, head, ...files.map((f) => f.data)]);
}

/**
 * Unpacks a bundle and checks every file's hash.
 *
 * @param bundle - The bundle bytes.
 * @returns The header and the files.
 * @throws Error when the bundle is damaged or a file's hash does not match.
 */
export function unpackBundle(bundle: Buffer): { game: string; folder: string; createdAt: string; files: Array<SnapshotFile & { data: Buffer }> } {
  if (bundle.length < MAGIC.length + 4 || !bundle.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("This is not a save snapshot.");
  const len = bundle.readUInt32BE(MAGIC.length);
  let at = MAGIC.length + 4 + len;
  if (at > bundle.length) throw new Error("The snapshot is cut short.");
  const head = JSON.parse(bundle.subarray(MAGIC.length + 4, at).toString("utf8")) as { game: string; folder: string; createdAt: string; files: SnapshotFile[] };
  const files = head.files.map((f) => {
    if (typeof f.rel !== "string" || !f.rel || isAbsolute(f.rel) || f.rel.split(/[\\/]/).some((p) => p === ".." || p === "")) throw new Error(`A file name in the snapshot is not safe: ${String(f.rel)}`);
    const data = bundle.subarray(at, at + f.size);
    at += f.size;
    if (data.length !== f.size || sha(data) !== f.sha256) throw new Error(`The hash of ${f.rel} does not match: the snapshot is damaged.`);
    return { ...f, data };
  });
  if (at !== bundle.length) throw new Error("The snapshot has extra bytes: it is damaged.");
  return { ...head, files };
}

interface Index {
  snapshots: SaveSnapshot[];
  queue: QueuedUpload[];
  games: WatchedGame[];
}

/**
 * Snapshots of game save folders, their upload queue and restores. Kept in `<root>/index.json` and
 * `<root>/<game>/<id>.ksnap`.
 */
export class SaveSnapshots {
  private index: Index | undefined;
  private flushing: Promise<number> | undefined;
  private chain: Promise<unknown> = Promise.resolve();

  /**
   * @param root - The folder for bundles and the index.
   * @param cloud - Where bundles are uploaded (undefined: kept on this computer only).
   * @param now - The clock (tests give their own).
   */
  constructor(
    private readonly root: string,
    private readonly cloud: () => SnapshotCloud | undefined,
    private readonly now: () => number = Date.now,
  ) {}

  private async load(): Promise<Index> {
    if (this.index) return this.index;
    try {
      const j = JSON.parse(await readFile(join(this.root, "index.json"), "utf8")) as Partial<Index>;
      this.index = { snapshots: j.snapshots ?? [], queue: j.queue ?? [], games: j.games ?? [] };
    } catch {
      this.index = { snapshots: [], queue: [], games: [] };
    }
    return this.index;
  }

  private async save(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    const file = join(this.root, "index.json");
    const tmp = uniqueTmp(file);
    await writeFile(tmp, JSON.stringify(this.index, null, 1));
    await replaceFile(tmp, file);
  }

  /** Runs changes to the index one at a time. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private bundlePath(s: Pick<SaveSnapshot, "game" | "id">): string {
    return join(this.root, safeName(s.game), `${s.id}.ksnap`);
  }

  /** @returns The snapshots (newest first), the upload queue and the watched games. */
  async list(game?: string): Promise<Index> {
    const i = await this.load();
    const snapshots = i.snapshots.filter((s) => !game || s.game === game).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { snapshots, queue: [...i.queue], games: [...i.games] };
  }

  /**
   * Sets the watched games.
   *
   * @param games - Name, save folder and (optional) process name of each.
   */
  async setGames(games: WatchedGame[]): Promise<void> {
    await this.serial(async () => {
      const i = await this.load();
      i.games = games.filter((g) => g.name && g.folder).map((g) => ({ name: g.name, folder: resolve(g.folder), ...(g.exe ? { exe: g.exe } : {}) }));
      await this.save();
    });
  }

  /**
   * Takes a snapshot of a save folder and queues its upload. Nothing is taken when the content equals the game's
   * newest snapshot.
   *
   * @param game - The game's name.
   * @param folder - Its save folder.
   * @param reason - Why (a game exit, the user, or just before a restore).
   * @returns The snapshot, or undefined when nothing changed or the folder is empty.
   */
  async capture(game: string, folder: string, reason: SnapshotReason = "manual"): Promise<SaveSnapshot | undefined> {
    const snap = await this.serial(async () => {
      const i = await this.load();
      const abs = resolve(folder);
      const files = await readSaveFolder(abs);
      if (!files.length) return undefined;
      const contentHash = contentHashOf(files);
      const last = i.snapshots.filter((s) => s.game === game).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (last?.contentHash === contentHash) return undefined;
      const createdAt = new Date(this.now()).toISOString();
      const bundle = packBundle({ game, folder: abs, createdAt }, files);
      const s: SaveSnapshot = {
        id: `${createdAt.replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`,
        game,
        folder: abs,
        createdAt,
        reason,
        newestMtime: Math.max(...files.map((f) => f.mtime)),
        bytes: bundle.length,
        sha256: sha(bundle),
        contentHash,
        files: files.length,
      };
      const path = this.bundlePath(s);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bundle);
      i.snapshots.push(s);
      i.queue.push({ id: s.id, tries: 0, nextAt: 0 });
      await this.prune(i, game);
      await this.save();
      return s;
    });
    if (snap) void this.flush().catch(() => undefined);
    return snap;
  }

  /** Removes the local bundles of a game beyond {@link KEEP_PER_GAME} that are safely in the cloud. */
  private async prune(i: Index, game: string): Promise<void> {
    const mine = i.snapshots.filter((s) => s.game === game).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const s of mine.slice(KEEP_PER_GAME)) {
      if (!s.driveId) continue;
      await rm(this.bundlePath(s), { force: true });
    }
  }

  /**
   * Uploads the queued snapshots whose wait is over. A failed upload stays queued with a longer wait
   * ({@link retryDelay}); when the cloud is not connected nothing is tried.
   *
   * @returns How many were uploaded.
   */
  flush(): Promise<number> {
    this.flushing ??= this.doFlush().finally(() => (this.flushing = undefined));
    return this.flushing;
  }

  private async doFlush(): Promise<number> {
    const cloud = this.cloud();
    if (!cloud?.connected) return 0;
    const due = (await this.load()).queue.filter((q) => q.nextAt <= this.now());
    let sent = 0;
    for (const q of due) {
      const s = (await this.load()).snapshots.find((x) => x.id === q.id);
      if (!s || s.driveId) {
        await this.serial(async () => {
          const i = await this.load();
          i.queue = i.queue.filter((x) => x.id !== q.id);
          await this.save();
        });
        continue;
      }
      try {
        const id = await cloud.upload(this.bundlePath(s), `${safeName(s.game)}--${s.id}--${s.sha256.slice(0, 16)}.ksnap`);
        await this.serial(async () => {
          const i = await this.load();
          const t = i.snapshots.find((x) => x.id === s.id);
          if (t) Object.assign(t, { driveId: id, uploadedAt: new Date(this.now()).toISOString() });
          i.queue = i.queue.filter((x) => x.id !== q.id);
          await this.save();
        });
        sent++;
      } catch (e) {
        await this.serial(async () => {
          const t = (await this.load()).queue.find((x) => x.id === q.id);
          if (t) Object.assign(t, { tries: t.tries + 1, nextAt: this.now() + retryDelay(t.tries + 1), lastError: e instanceof Error ? e.message.slice(0, 200) : String(e) });
          await this.save();
        });
      }
    }
    return sent;
  }

  /** Reads a snapshot's bundle (this computer first, then the cloud) and checks its hash. */
  private async bundleOf(s: SaveSnapshot): Promise<Buffer> {
    let problem = "";
    const path = this.bundlePath(s);
    if (existsSync(path)) {
      const b = await readFile(path);
      if (sha(b) === s.sha256) return b;
      problem = "The copy on this computer is damaged (hash mismatch).";
    }
    const cloud = this.cloud();
    if (s.driveId && cloud?.connected) {
      const b = await cloud.download(s.driveId);
      if (sha(b) !== s.sha256) throw new Error("The copy in Google Drive does not match the snapshot's hash: not restored.");
      return b;
    }
    throw new Error(problem || (s.driveId ? "Connect Google Drive to restore this snapshot." : "The snapshot's file is missing."));
  }

  /**
   * Restores a snapshot into its save folder. The bundle's and every file's hash are checked first. Without
   * `force`, the restore stops with warnings when the folder's saves changed after the snapshot and are in no
   * snapshot (they would be lost), or when a newer snapshot of the game exists. Before writing, the folder's
   * current content is snapshotted (undo). Files the snapshot does not have are left alone.
   *
   * @param id - The snapshot.
   * @param opts - `force`: restore despite the warnings.
   * @returns Whether it restored, the files written and the warnings.
   */
  async restore(id: string, opts: { force?: boolean } = {}): Promise<RestoreResult> {
    const s = (await this.load()).snapshots.find((x) => x.id === id);
    if (!s) throw new Error("No such snapshot.");
    const bundle = unpackBundle(await this.bundleOf(s));
    const current = await readSaveFolder(s.folder);
    const conflicts = await this.conflicts(s, current);
    if (conflicts.some((c) => c.kind === "same-content")) return { restored: false, files: 0, conflicts };
    if (conflicts.length && !opts.force) return { restored: false, files: 0, conflicts };
    const backup = current.length ? await this.capture(s.game, s.folder, "pre-restore") : undefined;
    for (const f of bundle.files) {
      const abs = resolve(s.folder, f.rel);
      if (abs !== s.folder && !abs.startsWith(s.folder + sep)) throw new Error(`${f.rel} is outside the save folder.`);
      await mkdir(dirname(abs), { recursive: true });
      const tmp = uniqueTmp(abs);
      await writeFile(tmp, f.data);
      await rename(tmp, abs);
      await utimes(abs, new Date(), new Date(f.mtime)).catch(() => undefined);
    }
    return { restored: true, files: bundle.files.length, conflicts, ...(backup ? { backupId: backup.id } : {}) };
  }

  /**
   * The warnings before restoring a snapshot over a folder's current files (timestamp and content-hash checks).
   *
   * @param s - The snapshot.
   * @param current - The folder's files now.
   */
  async conflicts(s: SaveSnapshot, current: SnapshotFile[]): Promise<RestoreConflict[]> {
    const out: RestoreConflict[] = [];
    const mine = (await this.load()).snapshots.filter((x) => x.game === s.game);
    if (current.length) {
      const hash = contentHashOf(current);
      if (hash === s.contentHash) return [{ kind: "same-content", message: "The save folder already has exactly this snapshot's files." }];
      const newest = Math.max(...current.map((f) => f.mtime));
      const backedUp = mine.some((x) => x.contentHash === hash);
      if (newest > Date.parse(s.createdAt) && !backedUp) {
        out.push({ kind: "newer-local", message: `The saves in the folder changed on ${new Date(newest).toISOString()}, after this snapshot, and are in no snapshot. They will be snapshotted first.` });
      }
    }
    const newer = mine.filter((x) => x.createdAt > s.createdAt && x.reason !== "pre-restore");
    if (newer.length) out.push({ kind: "newer-snapshot", message: `There ${newer.length === 1 ? "is a newer snapshot" : `are ${newer.length} newer snapshots`} of ${s.game}.` });
    return out;
  }

  /**
   * One check of the watched games: a game that was running at the last check and is not now has exited, so its
   * save folder is snapshotted.
   *
   * @param running - The running processes' file names, lower case.
   * @param before - The set from the last check (changed in place to this check's).
   * @returns The snapshots taken.
   */
  async checkExits(running: Set<string>, before: Set<string>): Promise<SaveSnapshot[]> {
    const taken: SaveSnapshot[] = [];
    for (const g of (await this.load()).games) {
      const exe = g.exe?.toLowerCase();
      if (!exe) continue;
      if (before.has(exe) && !running.has(exe)) {
        const s = await this.capture(g.name, g.folder, "exit").catch(() => undefined);
        if (s) taken.push(s);
      }
    }
    before.clear();
    for (const p of running) before.add(p);
    return taken;
  }
}

/**
 * The running processes' file names, lower case (Windows `tasklist`, else `ps`).
 *
 * @returns The names; empty when they cannot be read.
 */
export function runningProcesses(): Promise<Set<string>> {
  const win = process.platform === "win32";
  return new Promise((done) => {
    execFile(win ? "tasklist" : "ps", win ? ["/fo", "csv", "/nh"] : ["-A", "-o", "comm="], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
      if (err) return done(new Set());
      const names = String(out)
        .split(/\r?\n/)
        .map((l) => (win ? (/^"([^"]+)"/.exec(l)?.[1] ?? "") : (l.trim().split("/").pop() ?? "")).toLowerCase())
        .filter(Boolean);
      done(new Set(names));
    });
  });
}
