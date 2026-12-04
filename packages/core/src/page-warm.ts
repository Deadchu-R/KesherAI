/**
 * Page-cache warm-up for the next model file (llama-swap style, research 1.12): while the engine unloads the current
 * model, the next GGUF is read once, front to back, so the operating system keeps it in memory and the real load reads
 * it from RAM instead of the disk. Nothing is kept by KesherAI: the data is thrown away, only the OS cache remains.
 * It never fights the model for memory: it reads only as much as there is free RAM beyond a safety margin, it stops
 * the moment it is aborted (the load has started), and it yields between chunks so the machine stays responsive.
 */
import { open } from "node:fs/promises";
import { freemem } from "node:os";

/** One read, in bytes. */
const CHUNK = 16 * 1024 * 1024;
/** Memory left free for the system and the loading model while warming, in bytes. */
export const WARM_HEADROOM = 2 * 1024 ** 3;

/** What a warm-up did. */
export interface WarmResult {
  /** Bytes read. */
  bytes: number;
  /** Why it read less than the whole file (or nothing). */
  stopped?: "low-ram" | "aborted" | "unreadable";
}

/**
 * Reads a file once to bring it into the OS page cache.
 *
 * @param path - The model file (the caller has already checked it is an allowed model path).
 * @param opts - `signal` stops it; `freeBytes` reads the free RAM (injectable for tests); `headroom` is kept free.
 * @returns How much was read and why it stopped early, if it did.
 */
export async function warmFile(path: string, opts: { signal?: AbortSignal; freeBytes?: () => number; headroom?: number } = {}): Promise<WarmResult> {
  const free = opts.freeBytes ?? freemem;
  const headroom = opts.headroom ?? WARM_HEADROOM;
  let fh;
  try {
    fh = await open(path, "r");
  } catch {
    return { bytes: 0, stopped: "unreadable" };
  }
  try {
    const size = (await fh.stat()).size;
    // Only what fits beside the headroom: a partial warm still helps, evicting the running model's pages does not.
    const budget = Math.max(0, Math.min(size, free() - headroom));
    if (budget <= 0) return { bytes: 0, stopped: "low-ram" };
    const buf = Buffer.allocUnsafe(CHUNK);
    let done = 0;
    while (done < budget) {
      if (opts.signal?.aborted) return { bytes: done, stopped: "aborted" };
      // Free RAM can shrink while reading (the old model is still unloading): stop rather than push pages out.
      if (free() - headroom < CHUNK) return { bytes: done, stopped: "low-ram" };
      const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, budget - done), done);
      if (bytesRead === 0) break;
      done += bytesRead;
      await new Promise<void>((r) => setImmediate(r));
    }
    return done < size ? { bytes: done, stopped: "low-ram" } : { bytes: done };
  } catch {
    return { bytes: 0, stopped: "unreadable" };
  } finally {
    await fh.close().catch(() => undefined);
  }
}
