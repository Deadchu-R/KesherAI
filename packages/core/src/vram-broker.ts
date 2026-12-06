/**
 * Central VRAM broker: coordinates llama-server/MLX, ComfyUI `/free`, and
 * CPU-pinned audio models so concurrent chat, image generation and voice
 * workloads share one GPU without OOM crashes or zombie VRAM leaks.
 *
 * - **Drain:** before a heavy job starts, idle workers are asked to free
 *   their graphics memory (ComfyUI `/free`, chat slot park, audio unload).
 * - **Evict:** when free memory is still under the job's need after drain,
 *   the lowest-priority loaded worker is stopped; it reloads on next use.
 * - **Anti-thrash cooldown:** after an eviction the broker refuses new
 *   drains for 15 s so a failing job does not spin unload/load in a loop.
 *
 * The broker is pure state + callbacks; the server wires it to the real
 * engines (gpu-guard readings, LlamaEngine.parkSlot, ComfyUI /free,
 * CpuPool.unload) in `server/build-vram-broker.ts`.
 */

/** A worker the broker can drain or evict. */
export interface VramWorker {
  /** Stable id (e.g. "chat", "comfy", "stt", "tts"). */
  id: string;
  /** Kind of work; lower priority is evicted first. */
  kind: "chat" | "image" | "video" | "music" | "stt" | "tts" | "vision";
  /** Bytes of VRAM the worker holds now (0 when unloaded / CPU-only). */
  vramBytes: number;
  /** True when the worker is running a job and must not be touched. */
  busy: boolean;
  /**
   * Frees its VRAM without stopping the worker (ComfyUI `/free`, cache
   * flush). Returns how many bytes were actually freed.
   */
  drain?: () => Promise<number>;
  /** Stops the worker and frees all its VRAM. Returns true when it did. */
  evict?: (reason: string) => Promise<boolean>;
}

/** What the broker needs from the host at every decision. */
export interface VramBrokerDeps {
  /** Free VRAM on the card with the most free memory (bytes), or undefined when unknown. */
  freeVramBytes: () => number | undefined;
  /** The workers currently registered. */
  workers: () => Iterable<VramWorker>;
  /** Optional logger (kept short; the broker calls it rarely). */
  log?: (line: string) => void;
  /** Now-ms source (tests inject a fake). */
  now?: () => number;
}

/** Priority order: higher index = evicted first. Chat stays longest. */
const KIND_PRIORITY: Record<VramWorker["kind"], number> = {
  chat: 0,
  vision: 1,
  image: 2,
  video: 3,
  music: 4,
  tts: 5,
  stt: 6,
};

/** Anti-thrash cooldown after an eviction (ms). */
export const ANTI_THRASH_MS = 15_000;

/**
 * Result of {@link VramBroker.drainAndEvict}: what happened before the job starts.
 *
 * - `ok`: enough memory is free (after any drain/evict); go ahead.
 * - `wait`: not enough memory and nothing more can be freed; caller should
 *   retry later (the gate already queues).
 * - `cooldown`: an eviction just happened; wait out the anti-thrash window.
 */
export type DrainAndEvictResult =
  | { ok: true; freedBytes: number }
  | { ok: false; reason: "wait" | "cooldown"; needBytes: number; freeBytes: number };

/** Back-compat alias for callers written against the earlier name. */
export type PrepareResult = DrainAndEvictResult;

/**
 * The broker itself. Stateless between calls except for the last-eviction
 * timestamp (anti-thrash).
 */
export class VramBroker {
  private lastEvictAt = 0;

  constructor(private readonly deps: VramBrokerDeps) {}

  /**
   * Coordinates VRAM deallocation among llama-server/MLX, ComfyUI `/free`,
   * and CPU-pinned audio workers so a new job can fit on the card without
   * OOM or zombie leaks.
   *
   * 1. Drains every idle worker that supports a cheap free (ComfyUI `/free`,
   *    cache flush) — keeps the worker alive but gives back part of its VRAM.
   * 2. If still short, evicts the lowest-priority idle worker (stopping it
   *    entirely); it reloads on next use. Only one eviction per call — the
   *    15 s anti-thrash cooldown prevents a failing job from spinning
   *    unload/load in a loop.
   * 3. Never touches a busy worker or the requester itself.
   *
   * @param needBytes - VRAM the upcoming job requires (including margin).
   * @param requester - The worker id asking (never drained/evicted for itself).
   */
  async drainAndEvict(needBytes: number, requester: string): Promise<DrainAndEvictResult> {
    const now = (this.deps.now ?? Date.now)();
    const freeNow = this.deps.freeVramBytes() ?? 0;
    if (freeNow >= needBytes) return { ok: true, freedBytes: 0 };

    // Inside the anti-thrash window: do not churn, tell the caller to wait.
    if (now - this.lastEvictAt < ANTI_THRASH_MS) {
      return { ok: false, reason: "cooldown", needBytes, freeBytes: freeNow };
    }

    let freed = 0;

    // 1. Drain every idle worker that can give memory cheaply.
    for (const w of this.deps.workers()) {
      if (w.id === requester || w.busy || !w.drain || w.vramBytes <= 0) continue;
      try {
        const got = await w.drain();
        if (got > 0) freed += got;
      } catch (e) {
        this.deps.log?.(`vram-broker: drain ${w.id} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      const freeAfter = this.deps.freeVramBytes() ?? 0;
      if (freeAfter >= needBytes) return { ok: true, freedBytes: freed };
    }

    // 2. Evict the lowest-priority idle worker (not the requester) until it fits.
    const candidates = [...this.deps.workers()]
      .filter((w) => w.id !== requester && !w.busy && !!w.evict && w.vramBytes > 0)
      .sort((a, b) => KIND_PRIORITY[b.kind] - KIND_PRIORITY[a.kind] || b.vramBytes - a.vramBytes);

    for (const w of candidates) {
     const heldBefore = w.vramBytes;
     try {
     const did = await w.evict!(`vram for ${requester}`);
     if (did) {
     // Count what was actually freed: the worker may have already drained
     // part of its hold, so use the delta rather than the stale vramBytes.
     const heldAfter = w.vramBytes;
     const gave = Math.max(0, heldBefore - heldAfter);
     freed += gave > 0 ? gave : heldBefore;
     this.lastEvictAt = (this.deps.now ?? Date.now)();
     this.deps.log?.(`vram-broker: evicted ${w.id} (${w.kind}) for ${requester}.`);
     }
     } catch (e) {
     this.deps.log?.(`vram-broker: evict ${w.id} failed: ${e instanceof Error ? e.message : String(e)}`);
     }
     const freeAfter = this.deps.freeVramBytes() ?? 0;
     if (freeAfter >= needBytes) return { ok: true, freedBytes: freed };
     // After one eviction, stop: the cooldown protects against thrash.
     break;
     }

    const freeFinal = this.deps.freeVramBytes() ?? 0;
    return { ok: false, reason: "wait", needBytes, freeBytes: freeFinal };
  }

  /** Back-compat wrapper for code written against the earlier method name. */
  async prepare(needBytes: number, requester: string): Promise<PrepareResult> {
    return this.drainAndEvict(needBytes, requester);
  }

  /** Whether the broker is inside the anti-thrash window right now. */
  inCooldown(): boolean {
    const now = (this.deps.now ?? Date.now)();
    return now - this.lastEvictAt < ANTI_THRASH_MS;
  }

  /** Resets the anti-thrash timer (tests, manual recovery). */
  resetCooldown(): void {
    this.lastEvictAt = 0;
  }
}