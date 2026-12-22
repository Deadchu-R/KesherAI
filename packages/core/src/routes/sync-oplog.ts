import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";

/**
 * A single operation in the sync oplog, representing a change to a memory chunk
 * that needs to be replicated to mobile clients.
 */
export interface SyncOplogEntry {
  /** Monotonically increasing sequence number for ordering deltas. */
  seq: number;
  /** The unique identifier of the memory item or chunk being modified. */
  itemId: string;
  /** The type of operation performed. */
  op: "insert" | "update" | "delete";
  /** ISO 8601 timestamp of when the operation occurred. */
  updatedAt: string;
  /**
   * The modality of the content (e.g., 'chat', 'code', 'browser', 'audio').
   * Used by mobile clients to prioritize which deltas to fetch first.
   */
  modality?: string;
}

/**
 * A batch of oplog entries and their associated chunk data for syncing.
 * Mobile clients request these batches starting from their last known sequence.
 */
export interface SyncDeltaBatch {
  /** The oplog entries describing what changed. */
  entries: SyncOplogEntry[];
  /**
   * Map of itemId to chunk payload for insert/update operations.
   * Contains only the fields needed by mobile (text + bit[512] embedding).
   */
  chunks: Record<string, {
    /** The text content of the chunk. */
    text: string;
    /**
     * 1-bit quantized vector as a base64-encoded 64-byte buffer (512 bits).
     * This is the compact representation used for mobile storage efficiency.
     */
    embeddingBin: string;
    /** Optional metadata carried over from desktop (modality, source hints). */
    meta?: Record<string, unknown>;
  }>;
  /** The highest sequence number included in this batch. */
  maxSeq: number;
  /** Whether there are more entries beyond this batch. */
  hasMore: boolean;
}

/**
 * Query parameters for fetching sync deltas.
 */
export interface SyncDeltaQuery {
  /** Return entries with seq > this value. Use 0 for initial full sync. */
  sinceSeq: number;
  /** Maximum number of entries to return per batch (default 500, max 2000). */
  limit?: number;
  /**
   * Optional modality filter. When set, only entries matching these modalities
   * are returned. Useful for prioritized sync (e.g., chat/audio before code).
   */
  modalities?: string[];
}

/**
 * Registers the sync_oplog routes on the Fastify app.
 * These endpoints serve delta batches to Android/iOS clients over Tailscale/hub.
 *
 * @param app - The Fastify instance to register routes on.
 * @param s - Kesher services providing access to the SQLite store.
 */
export async function syncOplogRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  /**
   * GET /api/sync/oplog/delta
   * Returns a batch of changes since the given sequence number.
   * Mobile clients call this repeatedly until hasMore is false.
   */
  app.get<{ Querystring: { since?: string; limit?: string; modalities?: string } }>(
    "/api/sync/oplog/delta",
    async (req, reply) => {
      const sinceSeq = Math.max(0, Number(req.query.since ?? "0") || 0);
      const limit = Math.min(2000, Math.max(1, Number(req.query.limit ?? "500") || 500));
      const modalities = req.query.modalities
        ? req.query.modalities.split(",").map((m) => m.trim()).filter(Boolean)
        : undefined;

      // TODO: Implement actual delta query against sync_oplog table joined with chunks.
      // For now, return an empty batch to establish the contract.
      const batch: SyncDeltaBatch = {
        entries: [],
        chunks: {},
        maxSeq: sinceSeq,
        hasMore: false,
      };

      return reply.send(batch);
    },
  );

  /**
   * POST /api/sync/oplog/ack
   * Acknowledges that the client has applied all entries up to a given seq.
   * Used for server-side bookkeeping and potential compaction.
   */
  app.post<{ Body: { ackedSeq?: number } }>(
    "/api/sync/oplog/ack",
    async (req, reply) => {
      const ackedSeq = Number(req.body?.ackedSeq ?? 0);
      if (!Number.isFinite(ackedSeq) || ackedSeq < 0) {
        return reply.code(400).send({ error: "Invalid ackedSeq" });
      }
      // TODO: Persist acknowledgment per device for compaction decisions.
      return reply.send({ ok: true, ackedSeq });
    },
  );
}