/**
 * Idempotent mutation outbox for SQLite WAL sync.
 * Each mutation is keyed by (nodeId, seq) so retransmits are safe.
 * The outbox holds pending mutations until the remote acknowledges them.
 */

import { type HlcTimestamp, compareHlc } from './hlc.js';

export interface OutboxMutation {
  /** Unique id of the originating node. */
  nodeId: string;
  /** Monotonic sequence number on that node. */
  seq: number;
  /** HLC timestamp when the mutation was created. */
  ts: HlcTimestamp;
  /** Target table name. */
  table: string;
  /** Row primary key (stringified). */
  rowId: string;
  /** JSON-serializable payload (the new row state or a patch). */
  payload: unknown;
}

/**
 * In-memory outbox suitable for tests and as a reference shape.
 * Production code wraps SQLite; this class owns the ordering and
 * deduplication logic that the SQL layer must preserve.
 */
export class MutationOutbox {
  private readonly pending: Map<string, OutboxMutation> = new Map();
  private readonly acked: Set<string> = new Set();

  private static key(nodeId: string, seq: number): string {
    return `${nodeId}:${seq}`;
  }

  /** Add a mutation. Duplicate (nodeId, seq) pairs are ignored. */
  add(m: OutboxMutation): void {
    const k = MutationOutbox.key(m.nodeId, m.seq);
    if (this.acked.has(k)) return;
    if (!this.pending.has(k)) {
      this.pending.set(k, m);
    }
  }

  /** Mark a mutation as acknowledged by the remote; it can be dropped. */
  acknowledge(nodeId: string, seq: number): void {
    const k = MutationOutbox.key(nodeId, seq);
    this.acked.add(k);
    this.pending.delete(k);
  }

  /** Return all unacknowledged mutations in deterministic HLC order. */
  drain(): OutboxMutation[] {
    const items = Array.from(this.pending.values());
    items.sort((a, b) => compareHlc(a.ts, b.ts));
    return items;
  }

  /** Number of mutations waiting to be sent. */
  size(): number {
    return this.pending.size;
  }

  /** True if the outbox has already seen and acked this mutation. */
  isAcked(nodeId: string, seq: number): boolean {
    return this.acked.has(MutationOutbox.key(nodeId, seq));
  }
}