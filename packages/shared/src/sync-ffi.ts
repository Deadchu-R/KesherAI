/**
 * The sync FFI contract: reactive state subscriptions and delta ingestion, as the native binding exposes them
 * (napi on the desktop, UniFFI on iOS/Android) and as the in-memory fallback implements them.
 *
 * The native store is `native/remote-capture/src/node/binding.rs` (contract and ready source: docs/SYNC_FFI.md).
 * When the addon is missing, older or refused, the desktop uses {@link createMemorySync}, so the UI keeps working
 * and the tests can run against the same semantics.
 *
 * A delta is UTF-8 text, one operation per line: `a:<text>` appends a message, `e:<n>:<text>` replaces the message at
 * index `n`, `d:<n>` deletes it and `t:<n>` truncates the thread to its first `n` messages. A malformed delta throws
 * and leaves the thread as it was (a thread this delta created is dropped again).
 */

/** One thread's update: what a subscriber receives and what `threadState` returns for a late subscriber. */
export interface SyncUpdate {
  /** The thread this update is about. */
  readonly threadId: string;
  /** The thread's delta counter; a renderer skips an update whose `seq` it already rendered. */
  readonly seq: number;
  /** The HLC stamp of the last applied delta (empty before the first one). */
  readonly hlc: string;
  /** The thread's messages, oldest first — the snapshot a renderer reconciles against. */
  readonly messages: readonly string[];
}

/** What both stores provide to the UI layer, with the same semantics and the same errors. */
export interface SyncAdapter {
  /** Which store is behind it: `"napi"` the native binding, `"memory"` the in-process fallback. */
  readonly mode: "napi" | "memory";
  /**
   * Follow a thread's updates; an empty `threadId` follows every thread. Subscribing before the thread has state is
   * allowed — the first delta fills it in.
   *
   * @param threadId - The thread to follow, or `""` for every thread.
   * @param onDelta - Called after each applied delta, with the update the subscribers received.
   * @returns The subscription id for {@link SyncAdapter.unsubscribe}.
   */
  subscribe(threadId: string, onDelta: (update: SyncUpdate) => void): number;
  /**
   * Drop one subscription. Returns `false` for an unknown id, so calling it twice is safe.
   *
   * @param subId - The id {@link SyncAdapter.subscribe} returned.
   */
  unsubscribe(subId: number): boolean;
  /**
   * Apply one remote delta: bump the thread's `seq`, store the HLC stamp, notify that thread's subscribers and return
   * the update they received. An empty delta changes nothing (no `seq` bump, no notification).
   *
   * @param threadId - The thread the delta belongs to (never empty).
   * @param hlc - The delta's HLC stamp, stored as the thread's `hlc`.
   * @param delta - The delta's bytes, or its text.
   * @throws When the delta is not UTF-8 text or holds an unknown or out-of-range operation.
   */
  applyDelta(threadId: string, hlc: string, delta: Uint8Array | string): SyncUpdate;
  /**
   * A thread's current state for a late subscriber.
   *
   * @param threadId - The thread to read.
   * @returns Its update, or `null` when the thread has no state yet.
   */
  threadState(threadId: string): SyncUpdate | null;
  /** How many subscriptions are live — the leak check: back at 0 after every subscriber unsubscribed. */
  subscriptionCount(): number;
  /** How many threads hold state. */
  threadCount(): number;
  /** Teardown: release every subscription and clear every thread. Returns how many subscriptions were released. */
  reset(): number;
}

/** A thread's state inside {@link createMemorySync}. */
interface MemoryThread {
  seq: number;
  hlc: string;
  messages: string[];
}

/** One live subscription inside {@link createMemorySync}. */
interface MemorySub {
  threadId: string;
  onDelta: (update: SyncUpdate) => void;
}

/**
 * The in-memory store: the contract above without the native binding, used by tests and as the desktop's fallback.
 * Its delta parsing mirrors `apply_ops` in `native/remote-capture/src/node/binding.rs` line for line.
 *
 * @returns A fresh, empty adapter (`mode: "memory"`).
 */
export function createMemorySync(): SyncAdapter {
  const threads = new Map<string, MemoryThread>();
  const subs = new Map<number, MemorySub>();
  let nextSub = 1;

  const updateOf = (threadId: string, thread: MemoryThread): SyncUpdate => ({
    threadId,
    seq: thread.seq,
    hlc: thread.hlc,
    messages: [...thread.messages],
  });

  /** One delta line applied to a thread; returns how many operations ran (0 = nothing to do). */
  const applyOps = (text: string, thread: MemoryThread): number => {
    let ops = 0;
    for (const raw of text.split("\n")) {
      const line = raw.replace(/\r+$/, "");
      if (!line) continue;
      const colon = line.indexOf(":");
      const tag = colon < 0 ? line : line.slice(0, colon);
      const rest = colon < 0 ? "" : line.slice(colon + 1);
      if (tag === "a") {
        thread.messages.push(rest);
        ops += 1;
      } else if (tag === "d") {
        const index = parseIndex(rest);
        if (index >= thread.messages.length) throw new Error(`delete at ${index} is past the end`);
        thread.messages.splice(index, 1);
        ops += 1;
      } else if (tag === "t") {
        const keep = parseIndex(rest);
        if (keep < thread.messages.length) thread.messages.length = keep;
        ops += 1;
      } else if (tag === "e") {
        const split = rest.indexOf(":");
        if (split < 0) throw new Error("an edit needs an index and a message");
        const index = parseIndex(rest.slice(0, split));
        if (index >= thread.messages.length) throw new Error(`edit at ${index} is past the end`);
        thread.messages[index] = rest.slice(split + 1);
        ops += 1;
      } else {
        throw new Error(`unknown operation: ${line.slice(0, 40)}`);
      }
    }
    return ops;
  };

  const applyDelta = (threadId: string, hlc: string, delta: Uint8Array | string): SyncUpdate => {
    if (!threadId) throw new Error("a delta needs a thread id");
    const text =
      typeof delta === "string" ? delta : new TextDecoder("utf-8", { fatal: true }).decode(delta);
    // The delta applies to a copy and is committed only when every line was valid, so a malformed delta leaves the
    // thread exactly as it was — and a thread this call created is never inserted.
    const current = threads.get(threadId);
    const thread: MemoryThread = {
      seq: current?.seq ?? 0,
      hlc: current?.hlc ?? "",
      messages: [...(current?.messages ?? [])],
    };
    const ops = applyOps(text, thread);
    if (ops > 0) {
      thread.seq += 1;
      thread.hlc = hlc;
    }
    threads.set(threadId, thread);
    const update = updateOf(threadId, thread);
    if (ops > 0) {
      for (const sub of subs.values()) {
        if (!sub.threadId || sub.threadId === threadId) sub.onDelta(update);
      }
    }
    return update;
  };

  return {
    mode: "memory",
    subscribe(threadId, onDelta) {
      const id = nextSub;
      nextSub = Math.max(nextSub + 1, 1);
      subs.set(id, { threadId, onDelta });
      return id;
    },
    unsubscribe(subId) {
      return subs.delete(subId);
    },
    applyDelta,
    threadState(threadId) {
      const thread = threads.get(threadId);
      return thread ? updateOf(threadId, thread) : null;
    },
    subscriptionCount() {
      return subs.size;
    },
    threadCount() {
      return threads.size;
    },
    reset() {
      const released = subs.size;
      subs.clear();
      threads.clear();
      return released;
    },
  };
}

/**
 * An operation's index argument, strictly (the native store uses Rust's `parse::<usize>`, which rejects anything
 * that is not a plain non-negative integer).
 *
 * @param text - The argument after the operation's first `:`.
 * @throws When it is not a plain non-negative integer.
 */
function parseIndex(text: string): number {
  if (!/^\d+$/.test(text)) throw new Error(`bad index: ${text.slice(0, 12)}`);
  const value = Number(text);
  // Rust's parse::<usize> rejects anything beyond the integer range; keep the same wall here.
  if (!Number.isSafeInteger(value)) throw new Error(`bad index: ${text.slice(0, 12)}`);
  return value;
}
