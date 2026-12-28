/**
 * PC Health's disk manager, part 2: the whole-drive index.
 *
 * One scan of the drive builds a compact tree (every folder's total size, its largest sub-folders and largest files)
 * that is kept on disk. Browsing any folder, from the PC or the phone, then reads that tree: instant, no new walk.
 *
 * Scan engines: today the parallel walker below (many folders read at once; a few minutes for a big drive). The plan
 * (docs/research/gemini/…pc-health-a-full-disk.md) is a Rust helper reading the NTFS master file table, which the
 * person approves once with one Windows prompt; it will produce the same {@link DiskIndex}, so nothing above changes.
 * `engine` says which one made the index.
 *
 * Only reads sizes, names and times, never contents. Links and junctions are not followed.
 */
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { normPath, type DiskEnv } from "./disk-rules.js";
import { writeFileSafe } from "./replace-file.js";

/** A file kept in the index (only the large ones). */
export interface IndexFile {
  /** Name. */
  n: string;
  /** Bytes. */
  b: number;
  /** Modified time (ms since the epoch). */
  m: number;
}

/** A folder in the index. Short keys keep the cached file small. */
export interface IndexNode {
  /** Name (the root's is its path). */
  n: string;
  /** Bytes in it, all levels. */
  b: number;
  /** Files in it, all levels. */
  c: number;
  /** Sub-folders worth showing (largest first). */
  k?: IndexNode[];
  /** Large files directly in it (largest first). */
  f?: IndexFile[];
  /** The rest: small sub-folders and small files together. */
  o?: { b: number; c: number };
  /** Counted only partly (the scan hit its limit below here). */
  p?: 1;
}

/** The cached whole-drive index. */
export interface DiskIndex {
  at: string;
  /** How long the scan took. */
  ms: number;
  /** The drive root that was scanned. */
  root: string;
  /** What made it. */
  engine: "walker" | "mft";
  /** Entries (files and folders) seen. */
  entries: number;
  /** A limit stopped the scan, so sizes are at least what is shown. */
  partial: boolean;
  tree: IndexNode;
}

/** Where a running index scan is. */
export interface IndexProgress {
  folders: number;
  bytes: number;
  startedAt: string;
}

/** A folder being counted. */
interface Build {
  n: string;
  own: number;
  files: number;
  kids: Map<string, Build>;
  big: IndexFile[];
  partial: boolean;
}

/** Files at least this large are kept by name. */
export const KEEP_FILE_BYTES = 16 * 1024 ** 2;
/** Folders at least this large are kept by name (smaller ones are summed into "the rest"). */
export const KEEP_FOLDER_BYTES = 8 * 1024 ** 2;

/**
 * Walks one drive (or folder) with many folders read at once and builds the index.
 *
 * @param root - The drive root or folder.
 * @param o.maxMs - Time limit (default 15 min); past it the index is `partial`.
 * @param o.maxEntries - Entry limit (default 6 million).
 * @param o.concurrency - Folders read at once (default 24).
 * @param o.onProgress - Called about every 2 s.
 */
export async function buildIndex(root: string, o: { maxMs?: number; maxEntries?: number; concurrency?: number; onProgress?: (p: IndexProgress) => void } = {}): Promise<DiskIndex> {
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const deadline = started + (o.maxMs ?? 15 * 60_000);
  const maxEntries = o.maxEntries ?? 6_000_000;
  const top: Build = { n: root, own: 0, files: 0, kids: new Map(), big: [], partial: false };
  const stack: Array<{ dir: string; b: Build }> = [{ dir: root, b: top }];
  let seen = 0;
  let folders = 0;
  let bytes = 0;
  let partial = false;
  let active = 0;
  let lastTold = 0;

  const visit = async ({ dir, b }: { dir: string; b: Build }) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return; // no permission, or gone
    }
    folders++;
    const files: string[] = [];
    for (const e of entries) {
      seen++;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        const kid: Build = { n: e.name, own: 0, files: 0, kids: new Map(), big: [], partial: false };
        b.kids.set(e.name, kid);
        stack.push({ dir: join(dir, e.name), b: kid });
      } else if (e.isFile()) files.push(e.name);
    }
    // Sizes of this folder's files, a batch at a time.
    for (let i = 0; i < files.length; i += 64) {
      const batch = files.slice(i, i + 64);
      const stats = await Promise.all(batch.map((f) => lstat(join(dir, f)).then((s) => ({ f, size: s.size, m: s.mtimeMs }), () => undefined)));
      for (const st of stats) {
        if (!st) continue;
        b.own += st.size;
        b.files++;
        bytes += st.size;
        if (st.size >= KEEP_FILE_BYTES) b.big.push({ n: st.f, b: st.size, m: Math.round(st.m) });
      }
    }
  };

  const worker = async () => {
    for (;;) {
      if (seen >= maxEntries || Date.now() > deadline) {
        partial = true;
        return;
      }
      const job = stack.pop();
      if (!job) {
        if (active === 0) return;
        await new Promise((r) => setTimeout(r, 4));
        continue;
      }
      active++;
      try {
        await visit(job);
      } finally {
        active--;
      }
      if (o.onProgress && Date.now() - lastTold > 2000) {
        lastTold = Date.now();
        o.onProgress({ folders, bytes, startedAt });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, o.concurrency ?? 24) }, worker));
  return { at: startedAt, ms: Date.now() - started, root, engine: "walker", entries: seen, partial, tree: compact(top, partial && stack.length > 0) };
}

/**
 * The counted tree as the compact index: totals added up, small folders and files folded into "the rest".
 * Iterative post-order (a very deep tree must not overflow the stack).
 */
function compact(top: Build, partial: boolean): IndexNode {
  type Out = IndexNode;
  const result = new Map<Build, Out>();
  const order: Build[] = [];
  const todo = [top];
  while (todo.length) {
    const b = todo.pop()!;
    order.push(b);
    for (const k of b.kids.values()) todo.push(k);
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const b = order[i]!;
    const kids = [...b.kids.values()].map((k) => result.get(k)!);
    let bytes = b.own;
    let count = b.files;
    for (const k of kids) {
      bytes += k.b;
      count += k.c;
    }
    const shown = kids.filter((k) => k.b >= KEEP_FOLDER_BYTES).sort((x, y) => y.b - x.b).slice(0, 300);
    const big = b.big.sort((x, y) => y.b - x.b).slice(0, 40);
    const rest = bytes - shown.reduce((s, k) => s + k.b, 0) - big.reduce((s, f) => s + f.b, 0);
    const restCount = count - shown.reduce((s, k) => s + k.c, 0) - big.length;
    const node: Out = { n: b.n, b: bytes, c: count, ...(shown.length ? { k: shown } : {}), ...(big.length ? { f: big } : {}), ...(rest > 0 || restCount > 0 ? { o: { b: Math.max(0, rest), c: Math.max(0, restCount) } } : {}) };
    result.set(b, node);
  }
  const out = result.get(top)!;
  return partial ? { ...out, p: 1 } : out;
}

/** What the browse view shows for one line. */
export interface BrowseEntry {
  name: string;
  /** Full path. */
  path: string;
  bytes: number;
  kind: "dir" | "file" | "other";
  /** Files inside (folders and "other"). */
  files?: number;
  /** Share of the folder being browsed, 0 to 1. */
  share: number;
  /** A folder with more inside to open. */
  open: boolean;
  /** Modified time of a file (ms). */
  modified?: number;
}

/** One level of the browse view. */
export interface Browse {
  path: string;
  bytes: number;
  files: number;
  /** Where each step of the path leads (the drive first). */
  crumbs: Array<{ name: string; path: string }>;
  /** The folder above, if any. */
  parent?: string;
  entries: BrowseEntry[];
}

/**
 * One folder of the index with its contents sorted by size.
 *
 * @param idx - The index.
 * @param path - A folder inside the scanned root (the root itself when empty).
 * @param e - The places of this computer (path style).
 * @returns The folder's view, or `undefined` when the index does not have it (not scanned, or too small to be kept).
 */
export function browse(idx: DiskIndex, path: string | undefined, e: DiskEnv): Browse | undefined {
  const s = e.plat === "win32" ? "\\" : "/";
  const join2 = (a: string, b: string) => (a.endsWith(s) ? a + b : a + s + b);
  const want = path ? normPath(path, e) : normPath(idx.root, e);
  const rootN = normPath(idx.root, e);
  if (want !== rootN && !want.startsWith(rootN.endsWith(s) ? rootN : rootN + s)) return undefined;
  const rest = want === rootN ? [] : want.slice(rootN.endsWith(s) ? rootN.length : rootN.length + 1).split(s).filter(Boolean);
  let node = idx.tree;
  let at = idx.root;
  const crumbs = [{ name: idx.root, path: idx.root }];
  for (const seg of rest) {
    const next = node.k?.find((k) => (e.plat === "win32" ? k.n.toLowerCase() === seg : k.n === seg));
    if (!next) return undefined;
    node = next;
    at = join2(at, next.n);
    crumbs.push({ name: next.n, path: at });
  }
  const total = Math.max(1, node.b);
  const entries: BrowseEntry[] = [
    ...(node.k ?? []).map((k): BrowseEntry => ({ name: k.n, path: join2(at, k.n), bytes: k.b, kind: "dir", files: k.c, share: k.b / total, open: !!(k.k?.length || k.f?.length || k.o) })),
    ...(node.f ?? []).map((f): BrowseEntry => ({ name: f.n, path: join2(at, f.n), bytes: f.b, kind: "file", share: f.b / total, open: false, modified: f.m })),
    ...(node.o && node.o.b > 0 ? [{ name: "…", path: at, bytes: node.o.b, kind: "other" as const, files: node.o.c, share: node.o.b / total, open: false }] : []),
  ].sort((a, b) => b.bytes - a.bytes);
  const parent = crumbs.length > 1 ? crumbs[crumbs.length - 2]!.path : undefined;
  return { path: at, bytes: node.b, files: node.c, crumbs, ...(parent ? { parent } : {}), entries };
}

/** Where the index is kept. */
export const indexFile = (root: string, key = "") => join(root, key ? `disk-index-${key}.json` : "disk-index.json");

/** Reads the cached index of a drive (`key` from disk-drives.ts, none = the system drive); `undefined` when there is none or it is unreadable. */
export async function loadIndex(dataRoot: string, key = ""): Promise<DiskIndex | undefined> {
  try {
    const idx = JSON.parse(await readFile(indexFile(dataRoot, key), "utf8")) as DiskIndex;
    return idx?.tree && typeof idx.root === "string" ? idx : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps the index on disk (the next start, and the phone, read it from there). */
export async function saveIndex(dataRoot: string, idx: DiskIndex, key = ""): Promise<void> {
  await writeFileSafe(indexFile(dataRoot, key), JSON.stringify(idx));
}

/** The path separator of the running system, for callers that build paths. */
export const SEP = sep;
