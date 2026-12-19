/**
 * The local/cloud concurrency semaphore (docs/research/gemini/gemini-2026-12-01-kesherai-agents-models-talking.md,
 * item S): local inference runs behind a mutex with one owner, so parallel workers stop making the computer swap
 * RAM and thrash the GPU. Cloud providers are not touched here — the helper queue (helper-runs.ts) already caps
 * cloud workers at four, and a cloud API call costs no local memory.
 */
import type { Provider } from "./provider.js";

/** The message a cancelled wait throws. */
const CANCELLED = "Cancelled while waiting for the local model.";

/**
 * A first-in first-out mutex: one owner at a time, the others wait in line.
 * The slot passes straight from the owner to the next waiter, so the queue never drains.
 */
class Mutex {
  /** Whether someone holds the slot right now. */
  private held = false;
  /** The waiters in line, oldest first. */
  private readonly waiting: Array<{ wake: () => void }> = [];

  /**
   * Waits until the slot is free and takes it.
   *
   * @param signal - Cancels the wait: nothing is taken and nothing is left behind.
   * @throws Error if the wait was cancelled.
   */
  async take(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new Error(CANCELLED);
    if (!this.held) {
      this.held = true;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const entry = { wake: () => {} };
      const onCancel = () => {
        const at = this.waiting.indexOf(entry);
        if (at >= 0) this.waiting.splice(at, 1);
        reject(new Error(CANCELLED));
      };
      entry.wake = () => {
        signal?.removeEventListener("abort", onCancel);
        resolve();
      };
      this.waiting.push(entry);
      signal?.addEventListener("abort", onCancel, { once: true });
    }).then(() => {
      // An abort that arrived just as the slot was handed over: give it back.
      if (signal?.aborted) {
        this.give();
        throw new Error(CANCELLED);
      }
    });
  }

  /** Hands the slot to the next waiter, or frees it. */
  give(): void {
    const next = this.waiting.shift();
    if (next) next.wake();
    else this.held = false;
  }
}

/** The one slot every local model on this computer shares. */
const localInference = new Mutex();

/**
 * Wraps a provider on this computer so only one of its chat requests runs at a time (an Ollama/LM Studio model
 * with four workers on it made the machine swap instead of run). Providers whose location is `cloud` pass through
 * untouched.
 *
 * @param provider - The provider to wrap.
 * @returns The provider with its `chat` and `chatWithTools` queued; others are left alone.
 */
export function serialLocal(provider: Provider): Provider {
  if (provider.location === "cloud") return provider;
  return new Proxy(provider, {
    get: (target, prop, receiver) => {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof prop !== "string" || (prop !== "chat" && prop !== "chatWithTools") || typeof value !== "function") return value;
      const fn = value as (...args: unknown[]) => unknown;
      if (prop === "chat") {
        return async function* (...args: unknown[]) {
          await localInference.take(args[1] as AbortSignal | undefined);
          try {
            yield* fn.apply(target, args) as AsyncIterable<unknown>;
          } finally {
            localInference.give();
          }
        };
      }
      return async (...args: unknown[]) => {
        await localInference.take(args[1] as AbortSignal | undefined);
        try {
          return await fn.apply(target, args);
        } finally {
          localInference.give();
        }
      };
    },
  });
}
