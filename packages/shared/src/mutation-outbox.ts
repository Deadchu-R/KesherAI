/**
 * Idempotent mutation outbox for SQLite WAL sync.
 * Each mutation is keyed by (nodeId, seq) so re-delivery is safe.
 * Integrates with HybridLogicalClock so every enqueued mutation
 * receives a monotonically increasing HLC timestamp.
 */

import { HybridLogicalClock, hlcCompare, hlcToString } from './hlc.js';
import type { HlcTimestamp } from './hlc.js';

export interface OutboxMutation {
  /** Unique id: `${nodeId}:${seq}`. */
  id: string;
  /** HLC timestamp assigned at creation. */
  ts: HlcTimestamp;
  /** The table or collection this mutation targets. */
  table: string;
  /** Row key inside the table. */
  rowKey: string;
  /** Payload: null means delete. */
  payload: unknown;
  /** Monotonic sequence number on the originating node. */
  seq: number;
}

export interface MutationOutboxOptions {
  /** Pre-existing clock; one is created if omitted. */
  clock?: HybridLogicalClock;
}

export interface MutationOutbox {
  /** The clock backing this outbox. */
  readonly clock: HybridLogicalClock;
  /** Append a mutation, stamping it with the next tick(). Returns its id. */
  enqueue(m: Omit<OutboxMutation, 'id' | 'ts'>): string;
  /** Get all pending mutations sorted by HLC. */
  pending(): OutboxMutation[];
  /** Mark mutations as delivered (remove from pending). */
  ack(ids: string[]): void;
  /** Apply an incoming remote mutation idempotently. Returns true if new. */
  applyRemote(m: OutboxMutation): boolean;
  /** All applied mutation ids (for dedup). */
  appliedIds(): Set<string>;
}

/** Create an in-memory mutation outbox backed by a HybridLogicalClock. */
export function createMutationOutbox(nodeId: string, opts?: MutationOutboxOptions): MutationOutbox {
  const clock = opts?.clock ?? new HybridLogicalClock(nodeId);
  const pendingMap = new Map<string, OutboxMutation>();
  const applied = new Set<string>();
  let seqCounter = 0;

  return {
    get clock() { return clock; },

    enqueue(m) {
      seqCounter++;
      const ts = clock.tick();
      const id = `${ts.nodeId}:${seqCounter}`;
      if (applied.has(id)) return id;
      pendingMap.set(id, { ...m, ts, id, seq: seqCounter });
      return id;
    },

    pending() {
      const list = [...pendingMap.values()];
      list.sort((a, b) => hlcCompare(a.ts, b.ts));
      return list;
    },

    ack(ids) {
      for (const id of ids) pendingMap.delete(id);
    },

    applyRemote(m) {
      if (applied.has(m.id)) return false;
      applied.add(m.id);
      pendingMap.delete(m.id);
      // Merge remote timestamp into local clock so future ticks are > remote
      clock.merge(m.ts);
      return true;
    },

    appliedIds() {
      return new Set(applied);
    },
  };
}

/** Serialize an outbox mutation for transport/storage. */
export function serializeMutation(m: OutboxMutation): string {
  return JSON.stringify({ ...m, tsStr: hlcToString(m.ts) });
}