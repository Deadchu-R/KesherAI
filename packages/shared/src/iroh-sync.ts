/**
 * Dual-lane sync engine core for the iroh transport.
 *
 * Lane 1 (delta): small CRDT ops (chat-tree messages, settings) sent as a delta since a version vector,
 * over one QUIC stream. Lane 2 (blob): large attachments, content-addressed and fetched in chunks
 * (the iroh-blobs role). The native iroh side (napi-rs for Electron, UniFFI for iOS/Android) only has to
 * implement {@link SyncPeer} over a QUIC connection (LAN direct or NAT relay); this file holds all logic
 * that does not need the network, so it is testable without it.
 */

import { remotePeer, serveFrame } from "./iroh-wire.js";

/** Size of one blob chunk in bytes. */
export const BLOB_CHUNK_SIZE = 256 * 1024;

/** One CRDT operation. Messages are add-only; settings are last-writer-wins per name. */
export interface DeltaOp {
  /** Device that created the op. */
  device: string;
  /** Per-device sequence number, starting at 1 with no gaps. */
  seq: number;
  /** Lamport clock, for last-writer-wins. */
  clock: number;
  kind: "msg" | "setting";
  /** Message id, or setting name. */
  id: string;
  /** Parent message id in the chat tree (messages only). */
  parent?: string;
  value: string;
  /** Blob hashes attached to the message (the blob lane fetches them). */
  blobs?: string[];
}

/** Highest contiguous seq seen per device. */
export type VersionVector = Record<string, number>;

/** Describes a stored blob. */
export interface BlobInfo {
  hash: string;
  size: number;
  chunks: number;
}

/** What a remote device must offer so we can pull from it. Implemented by the native iroh binding. */
export interface SyncPeer {
  /** Delta lane: ops the peer has that are not covered by `vv`. */
  deltaSince(vv: VersionVector): Promise<DeltaOp[]>;
  /** Blob lane: info for a hash, or undefined when the peer does not have it. */
  blobInfo(hash: string): Promise<BlobInfo | undefined>;
  /** Blob lane: one chunk of a blob. */
  blobChunk(hash: string, index: number): Promise<Uint8Array>;
}

/** Result of one sync round. */
export interface SyncReport {
  opsApplied: number;
  blobsFetched: number;
  /** Hashes that failed verification or were missing on the peer (they are retried next round). */
  blobsFailed: string[];
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** One device's local state plus the sync logic. Also a {@link SyncPeer}, so two engines can sync in memory. */
export class SyncEngine implements SyncPeer {
  private readonly ops = new Map<string, DeltaOp>();
  private readonly vv: VersionVector = {};
  private readonly blobs = new Map<string, Uint8Array>();
  private clock = 0;

  /**
   * @param device unique id of this device.
   * @param hash content hash function (hex string); the same one on every device, e.g. BLAKE3 or SHA-256.
   */
  constructor(
    readonly device: string,
    private readonly hash: (data: Uint8Array) => string,
  ) {}

  /** Records a local op (message or setting) and returns it. */
  write(kind: DeltaOp["kind"], id: string, value: string, extra: { parent?: string; blobs?: string[] } = {}): DeltaOp {
    const op: DeltaOp = {
      device: this.device,
      seq: (this.vv[this.device] ?? 0) + 1,
      clock: this.clock + 1,
      kind,
      id,
      value,
      ...extra,
    };
    this.apply(op);
    return op;
  }

  /** Stores a blob and returns its hash. */
  putBlob(data: Uint8Array): string {
    const h = this.hash(data);
    this.blobs.set(h, data);
    return h;
  }

  /** Returns a stored blob, if present. */
  getBlob(hash: string): Uint8Array | undefined {
    return this.blobs.get(hash);
  }

  /** Applies an op idempotently. Returns false for a duplicate or an op that leaves a gap in its device's seq. */
  apply(op: DeltaOp): boolean {
    if (op.seq !== (this.vv[op.device] ?? 0) + 1) return false;
    this.vv[op.device] = op.seq;
    this.clock = Math.max(this.clock, op.clock);
    this.ops.set(`${op.device}:${op.seq}`, op);
    return true;
  }

  /** Current version vector (a copy). */
  versionVector(): VersionVector {
    return { ...this.vv };
  }

  /** Current value of a setting (last writer wins; the higher device id breaks a clock tie). */
  setting(name: string): string | undefined {
    let best: DeltaOp | undefined;
    for (const op of this.ops.values()) {
      if (op.kind !== "setting" || op.id !== name) continue;
      if (!best || op.clock > best.clock || (op.clock === best.clock && op.device > best.device)) best = op;
    }
    return best?.value;
  }

  /** All messages in a stable order (clock, device, seq). Every device gets the same order. */
  messages(): DeltaOp[] {
    const seen = new Set<string>();
    const out: DeltaOp[] = [];
    for (const op of this.ops.values()) {
      if (op.kind !== "msg" || seen.has(op.id)) continue;
      seen.add(op.id);
      out.push(op);
    }
    return out.sort((a, b) => a.clock - b.clock || cmp(a.device, b.device) || a.seq - b.seq);
  }

  /** Delta lane (serving side): every op not covered by the caller's version vector. */
  async deltaSince(vv: VersionVector): Promise<DeltaOp[]> {
    return [...this.ops.values()]
      .filter((o) => o.seq > (vv[o.device] ?? 0))
      .sort((a, b) => cmp(a.device, b.device) || a.seq - b.seq);
  }

  /** Blob lane (serving side): size and chunk count of a stored blob. */
  async blobInfo(hash: string): Promise<BlobInfo | undefined> {
    const d = this.blobs.get(hash);
    return d ? { hash, size: d.length, chunks: Math.max(1, Math.ceil(d.length / BLOB_CHUNK_SIZE)) } : undefined;
  }

  /** Blob lane (serving side): one chunk of a stored blob. */
  async blobChunk(hash: string, index: number): Promise<Uint8Array> {
    const d = this.blobs.get(hash);
    if (!d) throw new Error("unknown blob");
    return d.subarray(index * BLOB_CHUNK_SIZE, (index + 1) * BLOB_CHUNK_SIZE);
  }

  /**
   * Pulls from a peer: first the delta lane, then the blobs the new messages refer to.
   * Safe to call after any interruption; it resumes from the version vector and re-fetches only missing blobs.
   * @param peer the remote device.
   */
  async pullFrom(peer: SyncPeer): Promise<SyncReport> {
    const report: SyncReport = { opsApplied: 0, blobsFetched: 0, blobsFailed: [] };
    for (const op of await peer.deltaSince(this.versionVector())) if (this.apply(op)) report.opsApplied++;
    const wanted = new Set<string>();
    for (const op of this.ops.values()) for (const h of op.blobs ?? []) if (!this.blobs.has(h)) wanted.add(h);
    for (const h of wanted) {
      try {
        const info = await peer.blobInfo(h);
        if (!info) {
          report.blobsFailed.push(h);
          continue;
        }
        const data = new Uint8Array(info.size);
        let at = 0;
        for (let i = 0; i < info.chunks; i++) {
          const part = await peer.blobChunk(h, i);
          if (at + part.length > info.size) break;
          data.set(part, at);
          at += part.length;
        }
        if (at !== info.size || this.hash(data) !== h) report.blobsFailed.push(h);
        else {
          this.blobs.set(h, data);
          report.blobsFetched++;
        }
      } catch {
        report.blobsFailed.push(h);
      }
    }
    return report;
  }

  /** Two-way sync with another engine: pull from it, then let it pull from us. */
  async syncWith(other: SyncEngine): Promise<SyncReport> {
    const mine = await this.pullFrom(other);
    await other.pullFrom(this);
    return mine;
  }

  /** Pull from a remote device over the frame wire; `send` is the native iroh binding's one-frame round trip. */
  syncOverWire(send: (frame: Uint8Array) => Promise<Uint8Array>): Promise<SyncReport> {
    return this.pullFrom(remotePeer(send));
  }

  /** Accepting side for the native binding: answer one request frame from a dialing device. */
  serveWire(frame: Uint8Array): Promise<Uint8Array> {
    return serveFrame(this, frame);
  }
}
