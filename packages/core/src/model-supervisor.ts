/**
 * Hot-swap supervisor with RAM page-cache warming (docs/research/gemini/gemini-2026-12-01-kesherai-models-picking-the-id.md).
 *
 * When the task-aware router decides to swap the big local model, the OS has to read the new GGUF from disk. On a cold
 * cache that is seconds of I/O on top of the engine's own load; on a warm cache it is almost free. This module:
 *
 * 1. Warms the OS page cache for a candidate model *before* the engine asks for it, using a tiny helper that calls
 *    `posix_fadvise(POSIX_FADV_WILLNEED)` on Linux or `fcntl(F_RDADVISE)` on macOS. The helper runs in a child process
 *    so the Node event loop never blocks.
 * 2. Tracks which models are warm and for how long (the kernel drops pages under memory pressure, so warmth decays).
 * 3. Exposes a small surface the router can call (`warm`, `status`) without knowing about the platform details.
 *
 * Pure TypeScript except for the helper binary path; the helper itself lives outside this repo (built per platform)
 * and is optional — when it is missing, warming is silently skipped and the supervisor still works as a tracker.
 */

import { spawn } from "node:child_process";
import { access, constants, stat } from "node:fs/promises";
import { basename } from "node:path";
import type { ModelPick, RouteNeed } from "./model-router.js";

/** A model the supervisor knows about. */
export interface WarmEntry {
  /** Absolute path of the GGUF file. */
  path: string;
  /** When the last warm finished (ms since epoch). */
  warmedAt: number;
  /** Bytes warmed (the whole file, or the prefix when capped). */
  bytes: number;
  /** Whether the helper reported success. */
  ok: boolean;
}

/** What the supervisor reports about one model. */
export interface WarmStatus {
  /** The model is in the warm set and its pages are likely still resident. */
  warm: boolean;
  /** Seconds since the last successful warm (undefined when never warmed). */
  ageSec?: number;
  /** Bytes last warmed. */
  bytes?: number;
}

/** Options for {@link ModelSupervisor}. */
export interface SupervisorOpts {
  /** Path of the native warm helper binary. Undefined = warming disabled (tracking still works). */
  helperPath?: string;
  /** How many bytes of the file to warm (default: the whole file). Cap for very large models on small-RAM machines. */
  maxBytes?: number;
  /** After this many ms a warm entry is considered stale and dropped (default: 10 minutes). */
  ttlMs?: number;
  /** Called with diagnostic lines (tests, debug). */
  log?: (line: string) => void;
}

const DEFAULT_TTL_MS = 10 * 60 * 1000;

/**
 * Supervises hot-swaps of the big local model: warms the OS page cache ahead of time and tracks what is warm.
 * Thread-safe within a single Node process (no shared mutable state beyond the map); the helper binary does the
 * actual syscalls in its own address space.
 */
export class ModelSupervisor {
  private readonly entries = new Map<string, WarmEntry>();
  private readonly helperPath: string | undefined;
  private readonly maxBytes: number | undefined;
  private readonly ttlMs: number;
  private readonly log: (line: string) => void;

  constructor(opts: SupervisorOpts = {}) {
    this.helperPath = opts.helperPath;
    this.maxBytes = opts.maxBytes;
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.log = opts.log ?? (() => {});
  }

  /**
   * Warms the OS page cache for a GGUF file. Resolves when the helper finishes (or immediately when no helper is
   * configured). Never throws: failures are recorded in the entry and returned.
   *
   * @param path - Absolute path of the GGUF to warm.
   * @returns The entry written (ok=false when the helper failed or is missing).
   */
  async warm(path: string): Promise<WarmEntry> {
    const size = await stat(path).then((s) => s.size, () => 0);
    if (!size) {
      const entry: WarmEntry = { path, warmedAt: Date.now(), bytes: 0, ok: false };
      this.entries.set(path, entry);
      this.log(`warm: ${basename(path)} not found or empty`);
      return entry;
    }
    const bytes = this.maxBytes ? Math.min(this.maxBytes, size) : size;
    if (!this.helperPath) {
      // No helper: record intent so callers can still ask status(); the kernel will warm on first read anyway.
      const entry: WarmEntry = { path, warmedAt: Date.now(), bytes, ok: false };
      this.entries.set(path, entry);
      this.log(`warm: ${basename(path)} (${fmtBytes(bytes)}) — helper not configured`);
      return entry;
    }
    try {
      await access(this.helperPath, constants.X_OK);
    } catch {
      const entry: WarmEntry = { path, warmedAt: Date.now(), bytes, ok: false };
      this.entries.set(path, entry);
      this.log(`warm: helper ${this.helperPath} not executable`);
      return entry;
    }
    const ok = await runHelper(this.helperPath, path, bytes, this.log);
    const entry: WarmEntry = { path, warmedAt: Date.now(), bytes, ok };
    this.entries.set(path, entry);
    this.log(`warm: ${basename(path)} ${fmtBytes(bytes)} ${ok ? "ok" : "failed"}`);
    return entry;
  }

  /**
   * What the supervisor knows about one model right now.
   *
   * @param path - Absolute path of the GGUF.
   * @returns Its warmth status; `warm` is false when the entry is missing, stale, or the last warm failed.
   */
  status(path: string): WarmStatus {
    const e = this.entries.get(path);
    if (!e) return { warm: false };
    const ageMs = Date.now() - e.warmedAt;
    if (ageMs > this.ttlMs) {
      this.entries.delete(path);
      return { warm: false };
    }
    return { warm: e.ok, ageSec: Math.round(ageMs / 1000), bytes: e.bytes };
  }

  /** Drops stale entries (call periodically if you want to bound the map). */
  prune(): void {
    const now = Date.now();
    for (const [k, v] of this.entries) if (now - v.warmedAt > this.ttlMs) this.entries.delete(k);
  }

  /** All paths currently tracked (including failed ones, until they expire). */
  tracked(): readonly string[] {
    this.prune();
    return Array.from(this.entries.keys());
  }

  /**
   * Loads a model through the engine after warming its pages. The caller supplies a load function (typically
   * {@link import("./routes/engine.js").loadModel}) and an optional need from the task-aware router; the supervisor
   * warms the candidate first when it is not already warm, then delegates to the engine.
   *
   * @param path - Absolute GGUF path to load.
   * @param name - Display name passed to the engine.
   * @param loadFn - The engine's load function (resolves to the model id).
   * @param need - What the message needs (from the router); used for logging only.
   * @returns The model id the engine assigned.
   */
  async loadModel(
   path: string,
   name: string | undefined,
   loadFn: (p: string, n?: string) => Promise<string>,
   need?: RouteNeed,
   ): Promise<string> {
   const s = this.status(path);
   // Skip re-warming when an entry already exists (even if ok=false from a missing helper); the kernel will
   // warm on first read anyway, and repeating would just overwrite the timestamp.
   if (s.ageSec === undefined) await this.warm(path);
   const label = need?.need ? `${need.need}${need.strong ? "!" : ""}` : "general";
   this.log(`loadModel: ${basename(path)} (${label}) → engine`);
   return loadFn(path, name);
   }
}

/** Runs the native warm helper and resolves true/false. Times out after 60 s. */
function runHelper(bin: string, path: string, bytes: number, log: (l: string) => void): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      resolve(ok);
    };
    try {
      const child = spawn(bin, [path, String(bytes)], { stdio: ["ignore", "pipe", "pipe"] });
      const timer = setTimeout(() => {
        log(`warm-helper: timed out after 60 s`);
        try { child.kill(); } catch {}
        finish(false);
      }, 60_000);
      child.stdout.on("data", (d: Buffer) => log(`warm-helper: ${d.toString().trim()}`));
      child.stderr.on("data", (d: Buffer) => log(`warm-helper err: ${d.toString().trim()}`));
      child.once("error", (err) => {
        clearTimeout(timer);
        log(`warm-helper spawn error: ${err.message}`);
        finish(false);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        finish(code === 0);
      });
    } catch (err) {
      log(`warm-helper exception: ${err instanceof Error ? err.message : String(err)}`);
      finish(false);
    }
  });
}

function fmtBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GiB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MiB`;
  return `${Math.round(n / 1024)} KiB`;
}