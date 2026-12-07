/**
 * PC Health's disk manager, part 6: duplicate files in folders the person chooses (WORK_LIST "Duplicate finder";
 * research docs/research/gemini/gemini-2026-12-01-kesherai-pc-health-a-full-disk.md, "What to leave": never hash a
 * whole drive).
 *
 * Three cheap-to-expensive steps, each only on what the step before left:
 * 1. same size (from the file listing, no reading);
 * 2. same first and last 4 KB (two small reads per file);
 * 3. same SHA-256 of the whole file (streamed).
 * Hard links to one file (same device and inode) count once: they take no extra space.
 *
 * Only finds: removing a copy is the person's choice on the disk manager (the same guarded quarantine with 7-day undo
 * as any picked path). Runs in the heavy-jobs child process at low priority. Links and junctions are not followed.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { QUARANTINE_DIR } from "./disk-rules.js";

/** One copy. */
export interface DupeFile {
  path: string;
  /** Modified time (ms). */
  modified: number;
}

/** Files with the same content. */
export interface DupeGroup {
  /** Bytes of each copy. */
  bytes: number;
  /** SHA-256 (hex) of the content. */
  hash: string;
  /** Oldest first (the one to keep, usually). */
  files: DupeFile[];
  /** What removing all but one would free. */
  wasted: number;
}

/** The finder's answer. */
export interface DupeResult {
  at: string;
  ms: number;
  folders: string[];
  /** Files looked at (at least `minBytes`). */
  files: number;
  groups: DupeGroup[];
  /** Total of {@link DupeGroup.wasted}. */
  wasted: number;
  /** A limit stopped it (time or file count): there may be more. */
  partial: boolean;
}

/** Progress while it runs. */
export interface DupeProgress {
  step: "list" | "edges" | "hash";
  done: number;
  total: number;
}

/** Bytes read from each end in step 2. */
export const EDGE_BYTES = 4096;

interface Seen {
  path: string;
  size: number;
  modified: number;
  /** `dev:ino`, for hard links. */
  id: string;
}

/**
 * Groups items by a key and keeps groups of two or more.
 *
 * @param items - The items.
 * @param key - Their key (undefined drops the item).
 */
export function groupsOf<T>(items: T[], key: (t: T) => string | undefined): T[][] {
  const m = new Map<string, T[]>();
  for (const t of items) {
    const k = key(t);
    if (k === undefined) continue;
    const g = m.get(k);
    if (g) g.push(t);
    else m.set(k, [t]);
  }
  return [...m.values()].filter((g) => g.length > 1);
}

/** The first and last {@link EDGE_BYTES} of a file as one hex key, or undefined when it cannot be read. */
async function edges(path: string, size: number): Promise<string | undefined> {
  const fh = await open(path, "r").catch(() => undefined);
  if (!fh) return undefined;
  try {
    const n = Math.min(EDGE_BYTES, size);
    const a = Buffer.alloc(n);
    const b = Buffer.alloc(n);
    await fh.read(a, 0, n, 0);
    await fh.read(b, 0, n, Math.max(0, size - n));
    return createHash("sha1").update(a).update(b).digest("hex");
  } catch {
    return undefined;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/** SHA-256 of a whole file, streamed; undefined when it cannot be read. */
function fullHash(path: string): Promise<string | undefined> {
  return new Promise((done) => {
    const h = createHash("sha256");
    const s = createReadStream(path, { highWaterMark: 1024 * 1024 });
    s.on("data", (c) => h.update(c));
    s.on("error", () => done(undefined));
    s.on("end", () => done(h.digest("hex")));
  });
}

/**
 * Finds duplicate files inside the chosen folders.
 *
 * @param folders - The folders (each walked fully, links not followed). At most 10.
 * @param o.minBytes - Smaller files are ignored (default 1 MB).
 * @param o.maxFiles - Stop listing after this many files (default 300 000).
 * @param o.maxMs - Time limit (default 10 min); past it the result is `partial`.
 * @param o.onProgress - Called as it goes.
 */
export async function findDuplicates(folders: string[], o: { minBytes?: number; maxFiles?: number; maxMs?: number; onProgress?: (p: DupeProgress) => void } = {}): Promise<DupeResult> {
  const t0 = Date.now();
  const minBytes = o.minBytes ?? 1024 ** 2;
  const maxFiles = o.maxFiles ?? 300_000;
  const deadline = t0 + (o.maxMs ?? 10 * 60_000);
  const roots = [...new Set(folders)].slice(0, 10);
  let partial = false;
  const seen: Seen[] = [];
  const stack = [...roots];
  let listed = 0;
  // 1. List (iterative, so a deep tree cannot overflow the stack).
  while (stack.length) {
    if (Date.now() > deadline || listed >= maxFiles) {
      partial = true;
      break;
    }
    const dir = stack.pop()!;
    const ents = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of ents) {
      const p = join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (ent.name.toLowerCase() !== QUARANTINE_DIR) stack.push(p); // removed items, not copies the person keeps
      } else if (ent.isFile()) {
        listed++;
        const st = await lstat(p, { bigint: true }).catch(() => undefined);
        if (st && st.size >= BigInt(minBytes)) seen.push({ path: p, size: Number(st.size), modified: Number(st.mtimeMs), id: `${st.dev}:${st.ino}` });
      }
    }
    if (listed % 2000 === 0) o.onProgress?.({ step: "list", done: listed, total: 0 });
  }
  // Hard links: one entry per real file (keep the first path seen). Inode 0 (some file systems) is never merged.
  const real = new Map<string, Seen>();
  for (const s of seen) {
    const k = s.id.endsWith(":0") ? `${s.id}:${s.path}` : s.id;
    if (!real.has(k)) real.set(k, s);
  }
  // 2. Same size, then same edges.
  const bySize = groupsOf([...real.values()], (s) => String(s.size));
  const edgeCandidates = bySize.flat();
  const edgeKey = new Map<string, string>();
  let n = 0;
  for (const s of edgeCandidates) {
    if (Date.now() > deadline) {
      partial = true;
      break;
    }
    const k = await edges(s.path, s.size);
    if (k) edgeKey.set(s.path, `${s.size}:${k}`);
    if (++n % 200 === 0) o.onProgress?.({ step: "edges", done: n, total: edgeCandidates.length });
  }
  const byEdges = groupsOf(edgeCandidates, (s) => edgeKey.get(s.path));
  // 3. Whole-file hash, only for what is still a candidate.
  const hashCandidates = byEdges.flat();
  const hashOf = new Map<string, string>();
  n = 0;
  for (const s of hashCandidates) {
    if (Date.now() > deadline) {
      partial = true;
      break;
    }
    const h = await fullHash(s.path);
    if (h) hashOf.set(s.path, h);
    o.onProgress?.({ step: "hash", done: ++n, total: hashCandidates.length });
  }
  const groups: DupeGroup[] = groupsOf(hashCandidates, (s) => (hashOf.has(s.path) ? `${s.size}:${hashOf.get(s.path)}` : undefined))
    .map((g) => ({ bytes: g[0]!.size, hash: hashOf.get(g[0]!.path)!, files: g.map((s) => ({ path: s.path, modified: s.modified })).sort((a, b) => a.modified - b.modified), wasted: g[0]!.size * (g.length - 1) }))
    .sort((a, b) => b.wasted - a.wasted)
    .slice(0, 300);
  return { at: new Date().toISOString(), ms: Date.now() - t0, folders: roots, files: listed, groups, wasted: groups.reduce((t, g) => t + g.wasted, 0), partial };
}
