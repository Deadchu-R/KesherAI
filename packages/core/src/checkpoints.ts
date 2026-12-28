import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join, relative, resolve as resolvePath, sep } from "node:path";
import { backgroundGit, fastGitArgs } from "./bg-git.js";
import { writeFileSafe } from "./replace-file.js";

/**
 * Checkpoints for coding sessions: before each message, KesherAI saves the
 * project folder's state, so any point can be restored with one click.
 *
 * They live in a separate git store inside KesherAI's data folder (never in
 * the project's own .git, so the project's history stays untouched). The
 * project's .gitignore files apply, plus the usual build and cache folders
 * of Unity, Unreal, Node and .NET.
 *
 * Disk safety (a 63 GB drive once filled up with one store per chat):
 * - ONE object store per project folder (`shared/<hash of the path>.git`); every chat has its own refs and its own
 *   index file inside it, so identical files are stored once however many chats work on the folder.
 * - The store is packed in the background (`git gc --auto` every few checkpoints), never thousands of loose objects.
 * - Files over 50 MB and engine caches/builds are skipped.
 * - Retention: checkpoints older than N days go, then the oldest until the total is under the size cap; stores of
 *   deleted chats go; the old one-store-per-chat layout (`<chat>.git`) is only read, and removed by the same rules.
 * - Below 20 GB free on the data drive no new checkpoint is taken (and the owner is told once).
 *
 * PC load (06.12): every git run waits for a place in the app-wide background line (bg-git.ts, a few at once) and uses
 * the light per-run settings (untracked cache, no fsmonitor, no auto gc); one chat's checkpoints are taken one at a
 * time and at most one every few seconds (a message sent right after the last checkpoint points at it); the scan for
 * big files runs at most once an hour per store.
 */

/** One saved state. */
export interface Checkpoint {
  id: string;
  /** The message it was taken before. */
  label: string;
  at: string;
  /** Files changed since the previous checkpoint. */
  files: number;
  /** The shared store it lives in (absent for checkpoints made before the shared stores: they are in `<chat>.git`). */
  store?: string;
}

const EXCLUDES = [
  ".git/",
  "node_modules/",
  "Library/",
  "Temp/",
  "Logs/",
  "obj/",
  "Obj/",
  "Build/",
  "Builds/",
  "UserSettings/",
  "Binaries/",
  "Intermediate/",
  "DerivedDataCache/",
  "Saved/",
  ".vs/",
  "dist/",
  "*.tmp",
  // Packaged game data and disk images: huge, and rebuilt or reinstalled rather than restored.
  "*.pak",
  "*.vhdx",
  "*.vmdk",
  "*.iso",
];

/** Files bigger than this are left out (huge textures, videos, cooked builds): checkpoints stay fast and small. */
const BIG_FILE = 50 * 1024 * 1024;
const SKIP_DIRS = new Set(EXCLUDES.filter((e) => e.endsWith("/")).map((e) => e.slice(0, -1).toLowerCase()));

/**
 * The big files in a project (over 50 MB), as exclude lines, so a game
 * project's first checkpoint does not copy gigabytes of art.
 *
 * @param root - The project folder.
 * @param limit - How many entries to look at, at most.
 * @param min - Bigger than this many bytes counts as big (tests use a small one).
 * @returns Paths relative to it, with "/" separators.
 */
export async function bigFiles(root: string, limit = 200_000, min = BIG_FILE): Promise<string[]> {
  const out: string[] = [];
  const stack = [root];
  let seen = 0;
  while (stack.length && seen < limit) {
    const dir = stack.pop()!;
    for (const d of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      seen++;
      const full = join(dir, d.name);
      if (d.isDirectory()) {
        if (!SKIP_DIRS.has(d.name.toLowerCase())) stack.push(full);
      } else if (d.isFile() && ((await stat(full).catch(() => undefined))?.size ?? 0) > min) {
        out.push("/" + relative(root, full).split(sep).join("/"));
      }
    }
  }
  return out.slice(0, 5000);
}

const EXCLUDE_MARK = "# KesherAI checkpoints: skipped names and files over the size limit";
const IDENTITY = { GIT_AUTHOR_NAME: "KesherAI", GIT_AUTHOR_EMAIL: "checkpoints@kesher.local", GIT_COMMITTER_NAME: "KesherAI", GIT_COMMITTER_EMAIL: "checkpoints@kesher.local" };

/**
 * Runs git in the background line (bg-git.ts).
 *
 * @param fast - Put the light per-run settings first (off for `gc`, which `gc.auto=0` would turn into nothing).
 */
function git(args: string[], env: Record<string, string>, timeout = 120_000, fast = true): Promise<string> {
  return backgroundGit.run(() => new Promise<string>((resolve, reject) => {
    execFile("git", fast ? fastGitArgs(args) : args, { env: { ...process.env, ...env }, timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).toString().trim().split("\n").slice(-2).join(" ")));
      else resolve(stdout.toString().trim());
    });
  }));
}

/** Settings and test hooks for {@link Checkpoints}; everything is optional. */
export interface CheckpointOptions {
  /** Checkpoints older than this many days are removed (default 7). */
  retentionDays?: () => number;
  /** The whole checkpoints folder may take this many bytes; the oldest go first (default 5 GB). */
  maxBytes?: () => number;
  /** Below this much free space on the data drive no checkpoint is taken (default 20 GB). */
  minFreeBytes?: number;
  /** Free bytes on the drive of a folder (default: the system's). */
  freeBytes?: (dir: string) => Promise<number>;
  /** Called once when checkpoints stop for lack of space (and again after space came back and ran out again). */
  onLowSpace?: () => void;
  /** The time now in ms (tests give their own). */
  now?: () => number;
  /** A store is packed in the background after this many new checkpoints (default 5). */
  compactEvery?: number;
  /** How old an unreferenced loose object must be before it is deleted (git's date syntax; default 10 minutes). */
  pruneExpire?: string;
  /** Files over this many bytes are skipped (default 50 MB). */
  bigFileBytes?: number;
  /** A chat's next checkpoint within this many ms of its last one points at the last one instead of scanning again (default 10 s). */
  minGapMs?: number;
}

/** What the checkpoints take on disk, for the disk manager and Settings. */
export interface CheckpointUsage {
  bytes: number;
  /** Shared project stores and old one-per-chat stores. */
  shared: number;
  legacy: number;
  /** Checkpoints that can still be restored. */
  checkpoints: number;
  retentionDays: number;
  maxBytes: number;
}

/** What a cleanup did. */
export interface CleanupResult {
  freed: number;
  /** Checkpoints and old stores removed. */
  removed: number;
}

/** One chat's (or one game project's) checkpoint list, kept beside the shared stores. */
interface ConvRecord {
  workspace: string;
  list: Checkpoint[];
}

const DAY = 86_400_000;
const GB = 1024 ** 3;
/** A chat's checkpoint key is the chat id, or `<chat id>-g<10 hex>` for a game project it was given. */
const baseOf = (key: string) => key.replace(/-g[0-9a-f]{10}$/, "");
const safe = (key: string) => key.replace(/[^a-zA-Z0-9-]/g, "");

/** The id of the shared store for a project folder: a hash of its normalized path. */
export function storeIdFor(workspace: string): string {
  let p = resolvePath(workspace).replace(/[\\/]+$/, "");
  if (process.platform === "win32") p = p.toLowerCase();
  return createHash("sha1").update(p).digest("hex").slice(0, 16);
}

/** @returns The bytes of a file or of everything under a folder (0 when it is not there). */
async function sizeOf(path: string): Promise<number> {
  const st = await stat(path).catch(() => undefined);
  if (!st) return 0;
  if (!st.isDirectory()) return st.size;
  let sum = 0;
  for (const d of await readdir(path, { withFileTypes: true }).catch(() => [])) {
    const full = join(path, d.name);
    sum += d.isDirectory() ? await sizeOf(full) : ((await stat(full).catch(() => undefined))?.size ?? 0);
  }
  return sum;
}

async function defaultFree(dir: string): Promise<number> {
  try {
    await mkdir(dir, { recursive: true });
    const s = await statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Saves and restores project states for coding sessions. */
export class Checkpoints {
  private available?: Promise<boolean>;
  private cleaning?: Promise<CleanupResult>;
  private readonly compacting = new Set<string>();
  private readonly sinceCompact = new Map<string, number>();
  private noticed = false;
  /** Checkpoints being taken, by chat key: a second ask for the same key waits for the first. */
  private readonly taking = new Map<string, Promise<Checkpoint | undefined>>();
  private readonly o: Required<Omit<CheckpointOptions, "onLowSpace">> & Pick<CheckpointOptions, "onLowSpace">;

  /**
   * @param dir - KesherAI's checkpoints folder: `shared/<project>.git` (one object store per project folder),
   *   `conv/<chat>.json` (each chat's list) and, from before, `<chat>.git` (one store per chat).
   * @param opts - Settings getters (read each time, so Settings changes apply at once) and test hooks.
   */
  constructor(private readonly dir: string, opts: CheckpointOptions = {}) {
    this.o = {
      retentionDays: opts.retentionDays ?? (() => 7),
      maxBytes: opts.maxBytes ?? (() => 5 * GB),
      minFreeBytes: opts.minFreeBytes ?? 20 * GB,
      freeBytes: opts.freeBytes ?? defaultFree,
      now: opts.now ?? Date.now,
      compactEvery: opts.compactEvery ?? 5,
      pruneExpire: opts.pruneExpire ?? "10.minutes.ago",
      bigFileBytes: opts.bigFileBytes ?? BIG_FILE,
      minGapMs: opts.minGapMs ?? 10_000,
      onLowSpace: opts.onLowSpace,
    };
  }

  /** @returns Whether git is installed (checkpoints need it). */
  hasGit(): Promise<boolean> {
    this.available ??= git(["--version"], {}).then(
      () => true,
      () => false,
    );
    return this.available;
  }

  private readonly sharedDir = () => join(this.dir, "shared");
  private readonly convFile = (key: string) => join(this.dir, "conv", `${safe(key)}.json`);
  private readonly storePath = (id: string) => join(this.sharedDir(), `${id}.git`);
  private readonly legacyStore = (key: string) => join(this.dir, `${safe(key)}.git`);

  /**
   * Whether a checkpoint is saved for a key (a chat can have one key per game project).
   *
   * @param key - The chat's checkpoint key.
   * @param id - The checkpoint.
   */
  async has(key: string, id: string): Promise<boolean> {
    return (await this.list(key)).some((c) => c.id === id);
  }

  private env(storeId: string, key: string, workspace: string): Record<string, string> {
    const store = this.storePath(storeId);
    return { GIT_DIR: store, GIT_WORK_TREE: workspace, GIT_INDEX_FILE: join(store, `index-${safe(key)}`), ...IDENTITY };
  }

  private async record(key: string): Promise<ConvRecord> {
    try {
      return JSON.parse(await readFile(this.convFile(key), "utf8")) as ConvRecord;
    } catch {
      return { workspace: "", list: [] };
    }
  }

  private async saveRecord(key: string, rec: ConvRecord) {
    await mkdir(join(this.dir, "conv"), { recursive: true });
    await writeFileSafe(this.convFile(key), JSON.stringify({ ...rec, list: rec.list.slice(-200) }));
  }

  private async records(): Promise<Array<{ key: string; rec: ConvRecord }>> {
    const out: Array<{ key: string; rec: ConvRecord }> = [];
    for (const f of await readdir(join(this.dir, "conv")).catch(() => [] as string[])) {
      if (f.endsWith(".json")) out.push({ key: f.slice(0, -5), rec: await this.record(f.slice(0, -5)) });
    }
    return out;
  }

  /** Makes the shared store of a folder when it is missing, and keeps its skip list (big files, caches) fresh. */
  private async ensure(storeId: string, key: string, workspace: string): Promise<Record<string, string>> {
    const env = this.env(storeId, key, workspace);
    const store = this.storePath(storeId);
    if (!existsSync(join(store, "HEAD"))) {
      await mkdir(this.sharedDir(), { recursive: true });
      await git(["init", "--quiet"], env);
      for (const [k, v] of [
        ["core.autocrlf", "false"],
        ["core.quotepath", "false"],
        ["core.logAllRefUpdates", "false"],
        // Never leave thousands of loose objects: git packs them itself past this many (and we ask it every few checkpoints).
        ["gc.auto", "500"],
        ["gc.autoPackLimit", "8"],
        ["gc.autoDetach", "false"],
        ["gc.pruneExpire", this.o.pruneExpire],
      ] as const) await git(["config", k, v], env);
      await mkdir(join(store, "info"), { recursive: true });
    }
    await this.refreshExcludes(env, store, workspace);
    return env;
  }

  /**
   * Rewrites the store's skip list (built-in names plus every file over the size limit) at most once an hour (the scan
   * looks at up to 200,000 files, each one a call on the disk's thread pool), and
   * drops files that grew past the limit since they were saved.
   */
  private async refreshExcludes(env: Record<string, string>, store: string, workspace: string): Promise<void> {
    const file = join(store, "info", "exclude");
    const st = await stat(file).catch(() => undefined);
    const text = await readFile(file, "utf8").catch(() => "");
    // git's own template file (comments only) does not count as ours.
    if (st && text.startsWith(EXCLUDE_MARK) && this.o.now() - st.mtimeMs < 60 * 60_000) return;
    const big = await bigFiles(workspace, 200_000, this.o.bigFileBytes);
    const before = new Set(text.split("\n"));
    await writeFile(file, [EXCLUDE_MARK, ...EXCLUDES, ...big].join("\n") + "\n");
    const grown = big.filter((b) => !before.has(b)).map((b) => `:(literal)${b.slice(1)}`);
    for (let i = 0; i < grown.length; i += 50) await git(["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", ...grown.slice(i, i + 50)], env).catch(() => undefined);
  }

  /** Whether the data drive is too full for a new checkpoint (the owner is told once). */
  private async lowSpace(): Promise<boolean> {
    const free = await this.o.freeBytes(this.dir).catch(() => Number.POSITIVE_INFINITY);
    if (free >= this.o.minFreeBytes) {
      this.noticed = false;
      return false;
    }
    if (!this.noticed) {
      this.noticed = true;
      this.o.onLowSpace?.();
    }
    return true;
  }

  /**
   * Saves the folder's state (cheap when little changed): the files go into the folder's shared store (a file that
   * is already there is not stored again) and the chat gets its own named point.
   *
   * @param key - The chat's checkpoint key.
   * @param workspace - The project folder.
   * @param label - What it is before (the user's message).
   * @param fresh - Always scan the folder, even right after the last checkpoint (before a restore).
   * @returns The checkpoint, or undefined when git is missing or the drive is nearly full.
   */
  async snapshot(key: string, workspace: string, label: string, fresh = false): Promise<Checkpoint | undefined> {
    // One at a time per chat: a second ask waits for the first, then (being within the gap) points at its state.
    for (let busy = this.taking.get(key); busy; busy = this.taking.get(key)) await busy.catch(() => undefined);
    const run = this.take(key, workspace, label, fresh);
    this.taking.set(key, run);
    try {
      return await run;
    } finally {
      if (this.taking.get(key) === run) this.taking.delete(key);
    }
  }

  private async take(key: string, workspace: string, label: string, fresh: boolean): Promise<Checkpoint | undefined> {
    if (!(await this.hasGit()) || !existsSync(workspace)) return undefined;
    if (await this.lowSpace()) return undefined;
    const sid = storeIdFor(workspace);
    const recent = fresh ? undefined : await this.record(key);
    const last0 = recent?.list.at(-1);
    if (recent && last0?.store === sid && this.o.now() - Date.parse(last0.at) < this.o.minGapMs) {
      // Taken a moment ago: this message points at the same state, with no new scan of the folder.
      const cp: Checkpoint = { id: last0.id, label: label.slice(0, 200), at: new Date(this.o.now()).toISOString(), files: 0, store: sid };
      await this.saveRecord(key, { workspace, list: [...recent.list, cp] });
      return cp;
    }
    const env = await this.ensure(sid, key, workspace);
    await git(["add", "-A", "."], env, 600_000);
    const tree = await git(["write-tree"], env);
    const rec = await this.record(key);
    const last = rec.list.at(-1);
    const prev = last?.store === sid ? await git(["rev-parse", "--verify", "--quiet", `${last.id}^{tree}`], env).catch(() => "") : "";
    const at = new Date(this.o.now()).toISOString();
    let cp: Checkpoint;
    if (prev && prev === tree) {
      // Nothing changed since the last one: point this message at the same state.
      cp = { id: last!.id, label: label.slice(0, 200), at, files: 0, store: sid };
    } else {
      const files = prev ? (await git(["diff-tree", "-r", "--name-only", prev, tree], env)).split("\n").filter(Boolean).length : 0;
      const id = await git(["commit-tree", tree, "-m", label.slice(0, 200) || "checkpoint"], env);
      // A name for every checkpoint (no parent chain, so dropping an old one frees what only it held).
      await git(["update-ref", `refs/kesher/${safe(key)}/${id}`, id], env);
      cp = { id, label: label.slice(0, 200), at, files, store: sid };
    }
    await this.saveRecord(key, { workspace, list: [...rec.list, cp] });
    const n = (this.sinceCompact.get(sid) ?? 0) + 1;
    this.sinceCompact.set(sid, n >= this.o.compactEvery ? 0 : n);
    if (n >= this.o.compactEvery) void this.compact(sid).catch(() => undefined);
    return cp;
  }

  /**
   * Packs a store so it never keeps thousands of loose objects: `git gc --auto` (does work only past its limits), or
   * with `force` a full repack that also drops what no checkpoint needs any more. One run per store at a time.
   *
   * @param storeId - The shared store.
   * @param force - Repack and prune now.
   */
  async compact(storeId: string, force = false): Promise<void> {
    const store = this.storePath(storeId);
    if (this.compacting.has(storeId) || !existsSync(join(store, "HEAD"))) return;
    this.compacting.add(storeId);
    try {
      const env = { GIT_DIR: store };
      if (force) {
        await git(["repack", "-a", "-d", "-q"], env, 900_000);
        await git(["prune", `--expire=${this.o.pruneExpire}`], env, 900_000);
      } else await git(["gc", "--auto", "--quiet"], env, 900_000, false);
    } finally {
      this.compacting.delete(storeId);
    }
  }

  /** @returns A chat's checkpoints, oldest first (those from before the shared stores come first). */
  async list(key: string): Promise<Checkpoint[]> {
    return [...(await this.legacyIndex(key)), ...(await this.record(key)).list];
  }

  private async legacyIndex(key: string): Promise<Checkpoint[]> {
    try {
      return JSON.parse(await readFile(join(this.legacyStore(key), "kesher-checkpoints.json"), "utf8")) as Checkpoint[];
    } catch {
      return [];
    }
  }

  /**
   * Puts the folder back as it was at a checkpoint. The current state is
   * saved first, so restoring can itself be undone.
   *
   * @param key - The chat's checkpoint key.
   * @param workspace - The project folder.
   * @param id - The checkpoint.
   * @returns The checkpoint saved just before restoring.
   */
  async restore(key: string, workspace: string, id: string): Promise<Checkpoint | undefined> {
    const target = (await this.record(key)).list.find((c) => c.id === id);
    const old = !target && (await this.legacyIndex(key)).find((c) => c.id === id);
    if (!target && !old) throw new Error("No such checkpoint.");
    const before = await this.snapshot(key, workspace, `Before restoring to: ${(target ?? old as Checkpoint).label}`, true);
    if (target?.store) {
      if (!existsSync(join(this.storePath(target.store), "HEAD"))) throw new Error("No such checkpoint.");
      const env = this.env(target.store, key, workspace);
      // The index first matches the folder as it is, then becomes the checkpoint: files made since are removed, the rest put back.
      await git(["add", "-A", "."], env, 600_000);
      await git(["read-tree", "-u", "--reset", target.id], env, 600_000);
    } else {
      const env = { GIT_DIR: this.legacyStore(key), GIT_WORK_TREE: workspace, ...IDENTITY };
      await git(["add", "-A", "."], env, 600_000);
      await git(["reset", "--hard", "--quiet", target?.id ?? (old as Checkpoint).id], env, 600_000);
    }
    return before;
  }

  /**
   * Forgets a deleted chat's checkpoints (all its keys): its lists and old stores go now, its names in the shared
   * stores with the next cleanup.
   *
   * @param convId - The chat.
   */
  async forget(convId: string): Promise<void> {
    for (const { key } of await this.records()) if (baseOf(key) === convId) await rm(this.convFile(key), { force: true });
    for (const d of await readdir(this.dir).catch(() => [] as string[])) if (d.endsWith(".git") && baseOf(d.slice(0, -4)) === safe(convId)) await rm(join(this.dir, d), { recursive: true, force: true });
  }

  /**
   * @param measure - Counts the folder's bytes elsewhere (kesherd); undefined: count them here.
   * @returns What the checkpoints take on disk now.
   */
  async usage(measure?: (dir: string) => Promise<number | undefined>): Promise<CheckpointUsage> {
    const stores = (await readdir(this.sharedDir()).catch(() => [] as string[])).filter((d) => d.endsWith(".git"));
    const legacy = (await readdir(this.dir).catch(() => [] as string[])).filter((d) => d.endsWith(".git"));
    const kept = (await this.records()).reduce((n, r) => n + r.rec.list.length, 0);
    return { bytes: (await measure?.(this.dir)) ?? (await sizeOf(this.dir)), shared: stores.length, legacy: legacy.length, checkpoints: kept, retentionDays: this.o.retentionDays(), maxBytes: this.o.maxBytes() };
  }

  /**
   * Applies the retention rules once: stores of deleted chats go, then checkpoints older than the retention days (and
   * the old one-store-per-chat folders), then the oldest of the rest until the whole folder is under the size cap.
   * The newest checkpoint of every chat is never cut by the size cap. Runs one at a time; slow, so call it in the
   * background.
   *
   * @param live - The ids of the chats that still exist (stores of any other chat are removed); omit to keep all.
   * @param repack - Asked before each repack; false leaves the stores unpacked and skips the size cap (which needs them).
   * @returns The bytes freed and how many checkpoints / old stores were removed.
   */
  cleanup(live?: () => Iterable<string>, repack: () => boolean = () => true): Promise<CleanupResult> {
    this.cleaning ??= this.runCleanup(live ? new Set(live()) : undefined, repack).finally(() => (this.cleaning = undefined));
    return this.cleaning;
  }

  private async runCleanup(live: Set<string> | undefined, repack: () => boolean): Promise<CleanupResult> {
    const start = await sizeOf(this.dir);
    const cutoff = this.o.now() - this.o.retentionDays() * DAY;
    let removed = 0;
    const touched = new Set<string>();
    const gone = (key: string) => !!live && !live.has(baseOf(key));
    // Per-chat lists: deleted chats and checkpoints past the retention.
    for (const { key, rec } of await this.records()) {
      const keep = gone(key) ? [] : rec.list.filter((c) => Date.parse(c.at) >= cutoff);
      if (keep.length === rec.list.length) continue;
      removed += rec.list.length - keep.length;
      for (const c of rec.list) if (c.store) touched.add(c.store);
      if (keep.length) await this.saveRecord(key, { ...rec, list: keep });
      else await rm(this.convFile(key), { force: true });
    }
    // Old one-store-per-chat folders: by the time of their last checkpoint.
    const legacy = async () => {
      const out: Array<{ name: string; at: number }> = [];
      for (const d of await readdir(this.dir).catch(() => [] as string[])) {
        if (!d.endsWith(".git")) continue;
        const at = (await stat(join(this.dir, d, "kesher-checkpoints.json")).catch(() => stat(join(this.dir, d)).catch(() => undefined)))?.mtimeMs ?? 0;
        out.push({ name: d, at });
      }
      return out;
    };
    for (const l of await legacy()) {
      if (l.at >= cutoff && !gone(l.name.slice(0, -4))) continue;
      await rm(join(this.dir, l.name), { recursive: true, force: true });
      removed++;
    }
    await this.reconcile(touched, repack);
    // The size cap: oldest first, in rounds (each round re-measures after the stores are packed).
    const cap = this.o.maxBytes();
    let size = await sizeOf(this.dir);
    for (let round = 0; round < 8 && size > cap && repack(); round++) {
      const pool: Array<{ at: number; legacy?: string; key?: string; id?: string }> = (await legacy()).map((l) => ({ at: l.at, legacy: l.name }));
      for (const { key, rec } of await this.records()) for (const c of rec.list.slice(0, -1)) pool.push({ at: Date.parse(c.at), key, id: c.id });
      if (!pool.length) break;
      pool.sort((a, b) => a.at - b.at);
      const drop = pool.slice(0, Math.max(1, Math.ceil(pool.length / 4)));
      for (const d of drop) if (d.legacy) await rm(join(this.dir, d.legacy), { recursive: true, force: true });
      const byKey = new Map<string, Set<string>>();
      for (const d of drop) if (d.key) (byKey.get(d.key) ?? byKey.set(d.key, new Set()).get(d.key)!).add(d.id!);
      for (const [key, ids] of byKey) {
        const rec = await this.record(key);
        for (const c of rec.list) if (ids.has(c.id) && c.store) touched.add(c.store);
        await this.saveRecord(key, { ...rec, list: rec.list.filter((c) => !ids.has(c.id)) });
      }
      removed += drop.length;
      await this.reconcile(touched, repack);
      size = await sizeOf(this.dir);
    }
    // Stores nobody has touched still get their `gc --auto` (the first start after an update packs the old loose ones).
    for (const d of await readdir(this.sharedDir()).catch(() => [] as string[])) if (d.endsWith(".git") && !touched.has(d.slice(0, -4)) && repack()) await this.compact(d.slice(0, -4)).catch(() => undefined);
    return { freed: Math.max(0, start - size), removed };
  }

  /**
   * After checkpoints were dropped from the lists: removes their names (and the indexes of chats that are gone) from
   * the shared stores, deletes a store nothing refers to, and repacks the others so the space really comes back.
   */
  private async reconcile(stores: Set<string>, repack: () => boolean): Promise<void> {
    const all = await this.records();
    const wanted = new Set(all.flatMap(({ key, rec }) => rec.list.filter((c) => c.store).map((c) => `${c.store}:refs/kesher/${safe(key)}/${c.id}`)));
    const keys = new Set(all.map((r) => safe(r.key)));
    for (const d of await readdir(this.sharedDir()).catch(() => [] as string[])) {
      if (!d.endsWith(".git")) continue;
      const sid = d.slice(0, -4);
      const store = join(this.sharedDir(), d);
      if (!all.some((r) => r.rec.list.some((c) => c.store === sid))) {
        await rm(store, { recursive: true, force: true });
        continue;
      }
      for (const f of await readdir(store).catch(() => [] as string[])) if (f.startsWith("index-") && !keys.has(f.slice(6))) await rm(join(store, f), { force: true });
      const refs = (await git(["for-each-ref", "--format=%(refname)", "refs/kesher/"], { GIT_DIR: store }).catch(() => "")).split("\n").filter(Boolean);
      const stale = refs.filter((r) => !wanted.has(`${sid}:${r}`));
      for (const r of stale) await git(["update-ref", "-d", r], { GIT_DIR: store }).catch(() => undefined);
      if ((stale.length || stores.has(sid)) && repack()) await this.compact(sid, true).catch(() => undefined);
    }
  }
}
