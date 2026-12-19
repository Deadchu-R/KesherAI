import { watch, type FSWatcher } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { extname, join, sep } from "node:path";
import { EXTRA_IGNORED, symbolsOf } from "./code-intel.js";
import { IGNORED_DIRS } from "./workspace.js";

/**
 * kesher-fs (M3, research 16 "KesherAI to Rust"): the local file and code index.
 *
 * Three parts, the same shape the Rust helper will have, so callers do not change when it lands:
 * - Scan: an async walker that reads many folders at once (a pool of `concurrency` reads) and keeps only
 *   size and modified time per file, in one map keyed by the forward-slash relative path.
 * - Watcher: `fs.watch` with `recursive` (ReadDirectoryChangesW on Windows, FSEvents on macOS, inotify on
 *   Linux; what the Rust `notify` crate wraps). Events are gathered for `debounceMs` and applied as one batch:
 *   a changed file is stat'ed again, a new folder is walked, a removed path drops its whole subtree.
 * - Symbols: parsed lazily, only when asked, through a {@link SymbolParser} (today the regex parser of
 *   code_map; a tree-sitter parser plugs in the same way) and kept in a small LRU keyed by size + mtime.
 *   File contents are never kept, so RAM grows with the number of paths, not with the project's bytes.
 */

/** One indexed file. */
export interface FsEntry {
  /** Bytes. */
  size: number;
  /** Modified time (ms since the epoch). */
  mtime: number;
}

/** Turns a file's text into the names it defines (e.g. `class Player`, `Jump()`). */
export type SymbolParser = (text: string, ext: string) => string[];

/** Options for {@link FsIndex}. */
export interface FsIndexOptions {
  /** Folder reads in flight at once (default 32). */
  concurrency?: number;
  /** Stop counting after this many files; the index is then marked partial (default 1,000,000). */
  maxFiles?: number;
  /** Files whose symbols are kept (LRU, default 2,000). */
  symbolCache?: number;
  /** Larger files are not parsed for symbols (default 1 MB). */
  maxParseBytes?: number;
  /** The symbol parser (default: code_map's regex parser). */
  parser?: SymbolParser;
  /** True for a folder name that is never walked (default: dot folders and build/vendor folders). */
  ignoreDir?: (name: string) => boolean;
  /** Watcher events are applied together after this quiet time (default 150 ms). */
  debounceMs?: number;
  /** Called after each applied watcher batch with the paths that changed or were removed. */
  onChange?: (changed: string[], removed: string[]) => void;
}

/** Numbers for the status card and the speed check. */
export interface FsIndexStats {
  files: number;
  dirs: number;
  bytes: number;
  /** How long the last full scan took. */
  ms: number;
  /** Files per second of the last full scan. */
  filesPerSec: number;
  /** The scan stopped at `maxFiles`. */
  partial: boolean;
  watching: boolean;
  /** Watcher events received since the start. */
  events: number;
  /** Files with symbols in the cache. */
  symbolFiles: number;
  /** The process heap in MB (to see that it stays flat while watching). */
  heapMb: number;
}

/** The default folder filter: dot folders and the folders code_map skips. */
export function defaultIgnoreDir(name: string): boolean {
  return name.startsWith(".") || IGNORED_DIRS.has(name) || EXTRA_IGNORED.has(name);
}

const STAT_CHUNK = 256;

/** The file and code index of one folder. */
export class FsIndex {
  readonly root: string;
  private readonly files = new Map<string, FsEntry>();
  private readonly symbolsLru = new Map<string, { size: number; mtime: number; symbols: string[] }>();
  private readonly opts: Required<Omit<FsIndexOptions, "onChange">> & Pick<FsIndexOptions, "onChange">;
  private dirs = 0;
  private lastMs = 0;
  private partial = false;
  private events = 0;
  private watcher: FSWatcher | undefined;
  private pending = new Set<string>();
  private dirtyAll = false;
  private timer: NodeJS.Timeout | undefined;
  private flushing: Promise<void> = Promise.resolve();

  /**
   * @param root - The folder to index (absolute).
   * @param options - See {@link FsIndexOptions}.
   */
  constructor(root: string, options: FsIndexOptions = {}) {
    this.root = root;
    this.opts = {
      concurrency: Math.max(1, options.concurrency ?? 32),
      maxFiles: options.maxFiles ?? 1_000_000,
      symbolCache: Math.max(1, options.symbolCache ?? 2_000),
      maxParseBytes: options.maxParseBytes ?? 1_000_000,
      parser: options.parser ?? symbolsOf,
      ignoreDir: options.ignoreDir ?? defaultIgnoreDir,
      debounceMs: options.debounceMs ?? 150,
      onChange: options.onChange,
    };
  }

  /**
   * Walks the whole folder again and replaces the index. Symbols of unchanged files stay cached.
   *
   * @returns The stats after the scan.
   */
  async scan(): Promise<FsIndexStats> {
    const t0 = performance.now();
    this.files.clear();
    this.dirs = 0;
    this.partial = false;
    await this.walk("");
    this.lastMs = performance.now() - t0;
    for (const key of this.symbolsLru.keys()) if (!this.files.has(key)) this.symbolsLru.delete(key);
    return this.stats();
  }

  /** Walks `startRel` (a folder, "" for the root) with a pool of parallel folder reads. */
  private walk(startRel: string): Promise<void> {
    const queue: string[] = [startRel];
    let active = 0;
    return new Promise<void>((resolve) => {
      const pump = (): void => {
        while (active < this.opts.concurrency && queue.length > 0) {
          const rel = queue.pop()!;
          active++;
          this.readDir(rel, queue)
            .catch(() => undefined)
            .finally(() => {
              active--;
              if (active === 0 && queue.length === 0) resolve();
              else pump();
            });
        }
        if (active === 0 && queue.length === 0) resolve();
      };
      pump();
    });
  }

  private async readDir(rel: string, queue: string[]): Promise<void> {
    if (this.files.size >= this.opts.maxFiles) {
      this.partial = true;
      return;
    }
    const abs = rel ? join(this.root, rel) : this.root;
    const entries = await readdir(abs, { withFileTypes: true });
    this.dirs++;
    const names: string[] = [];
    for (const e of entries) {
      // Links and junctions are not followed (isDirectory/isFile are false for them).
      if (e.isDirectory()) {
        if (!this.opts.ignoreDir(e.name)) queue.push(rel ? `${rel}/${e.name}` : e.name);
      } else if (e.isFile()) names.push(e.name);
    }
    for (let i = 0; i < names.length; i += STAT_CHUNK) {
      const chunk = names.slice(i, i + STAT_CHUNK);
      const stats = await Promise.all(chunk.map((n) => lstat(join(abs, n)).catch(() => undefined)));
      for (let j = 0; j < chunk.length; j++) {
        const st = stats[j];
        if (!st || !st.isFile()) continue;
        if (this.files.size >= this.opts.maxFiles) {
          this.partial = true;
          return;
        }
        this.files.set(rel ? `${rel}/${chunk[j]}` : chunk[j]!, { size: st.size, mtime: st.mtimeMs });
      }
    }
  }

  /**
   * One file's entry.
   *
   * @param rel - Forward-slash path relative to the root.
   */
  get(rel: string): FsEntry | undefined {
    return this.files.get(rel);
  }

  /** Number of files in the index. */
  get size(): number {
    return this.files.size;
  }

  /**
   * Paths whose text contains `query` (case-insensitive), in index order.
   *
   * @param query - Part of a path or file name.
   * @param limit - At most this many (default 50).
   */
  find(query: string, limit = 50): string[] {
    const q = query.toLowerCase();
    const out: string[] = [];
    for (const rel of this.files.keys()) {
      if (rel.toLowerCase().includes(q)) out.push(rel);
      if (out.length >= limit) break;
    }
    return out;
  }

  /**
   * The names a file defines, parsed on first use and cached while its size and mtime stay the same.
   *
   * @param rel - Forward-slash path relative to the root.
   * @returns The symbols, or [] for an unknown, too large or unreadable file.
   */
  async symbols(rel: string): Promise<string[]> {
    const entry = this.files.get(rel);
    if (!entry || entry.size > this.opts.maxParseBytes) return [];
    const hit = this.symbolsLru.get(rel);
    if (hit && hit.size === entry.size && hit.mtime === entry.mtime) {
      this.symbolsLru.delete(rel);
      this.symbolsLru.set(rel, hit);
      return hit.symbols;
    }
    const text = await readFile(join(this.root, rel), "utf8").catch(() => undefined);
    if (text === undefined) return [];
    const symbols = this.opts.parser(text, extname(rel));
    this.symbolsLru.delete(rel);
    this.symbolsLru.set(rel, { size: entry.size, mtime: entry.mtime, symbols });
    while (this.symbolsLru.size > this.opts.symbolCache) this.symbolsLru.delete(this.symbolsLru.keys().next().value!);
    return symbols;
  }

  /**
   * Starts the recursive watcher. Safe to call twice.
   *
   * @returns A function that stops it.
   */
  watch(): () => void {
    if (!this.watcher) {
      this.watcher = watch(this.root, { recursive: true }, (_event, name) => {
        this.events++;
        if (name) this.pending.add(String(name).split(sep).join("/"));
        else this.dirtyAll = true;
        this.schedule();
      });
      // A lost watcher (folder removed, handle limit) leaves the last index; the next scan() refreshes it.
      this.watcher.on("error", () => this.unwatch());
    }
    return () => this.unwatch();
  }

  /** Stops the watcher and drops events not applied yet. */
  unwatch(): void {
    this.watcher?.close();
    this.watcher = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
    this.dirtyAll = false;
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.opts.debounceMs);
    this.timer.unref?.();
  }

  /**
   * Applies the gathered watcher events now (tests and callers that need the index current).
   *
   * @returns When the batch is applied.
   */
  flush(): Promise<void> {
    this.flushing = this.flushing.then(() => this.applyPending()).catch(() => undefined);
    return this.flushing;
  }

  private async applyPending(): Promise<void> {
    if (this.dirtyAll) {
      this.dirtyAll = false;
      this.pending.clear();
      await this.scan();
      this.opts.onChange?.([], []);
      return;
    }
    const batch = [...this.pending];
    this.pending.clear();
    const changed: string[] = [];
    const removed: string[] = [];
    for (const rel of batch) {
      if (!rel || rel.split("/").some((part) => this.opts.ignoreDir(part))) continue;
      const st = await lstat(join(this.root, rel)).catch(() => undefined);
      if (st?.isFile()) {
        const old = this.files.get(rel);
        if (old && old.size === st.size && old.mtime === st.mtimeMs) continue;
        if (!old && this.files.size >= this.opts.maxFiles) {
          this.partial = true;
          continue;
        }
        this.files.set(rel, { size: st.size, mtime: st.mtimeMs });
        changed.push(rel);
      } else if (st?.isDirectory()) {
        const before = this.files.size;
        await this.walk(rel);
        if (this.files.size !== before) changed.push(rel);
      } else if (!st) {
        if (this.files.delete(rel)) {
          this.symbolsLru.delete(rel);
          removed.push(rel);
          continue;
        }
        // A removed folder: drop everything under it.
        const prefix = `${rel}/`;
        for (const key of this.files.keys()) {
          if (key.startsWith(prefix)) {
            this.files.delete(key);
            this.symbolsLru.delete(key);
            removed.push(key);
          }
        }
      }
    }
    if (changed.length || removed.length) this.opts.onChange?.(changed, removed);
  }

  /** The current numbers. */
  stats(): FsIndexStats {
    let bytes = 0;
    for (const e of this.files.values()) bytes += e.size;
    return {
      files: this.files.size,
      dirs: this.dirs,
      bytes,
      ms: Math.round(this.lastMs),
      filesPerSec: this.lastMs > 0 ? Math.round((this.files.size / this.lastMs) * 1000) : 0,
      partial: this.partial,
      watching: Boolean(this.watcher),
      events: this.events,
      symbolFiles: this.symbolsLru.size,
      heapMb: Math.round(process.memoryUsage().heapUsed / 1_048_576),
    };
  }
}
