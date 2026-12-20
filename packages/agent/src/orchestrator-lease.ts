/**
 * Orchestrator lease and handoff checkpoint. A lease has a monotonically
 * increasing `owner_epoch`; every checkpoint write carries the epoch of its
 * writer, so a stale or concurrent writer is rejected.
 */

/** Who holds the orchestrator role right now. */
export interface OrchestratorLease {
  owner_id: string;
  owner_epoch: number;
}

/** What the current owner has done, so a successor can continue without redoing it. */
export interface OrchestratorCheckpoint {
  owner_epoch: number;
  /** Id of the operation that wrote this checkpoint (idempotency key). */
  op_id: string;
  completed_steps: string[];
  touched_files: string[];
}

/** Result of a write attempt. */
export type LeaseWrite =
  | { ok: true; checkpoint: OrchestratorCheckpoint }
  | { ok: false; reason: "stale_epoch" | "not_owner" | "invalid" };

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/**
 * True when `v` has the exact checkpoint shape.
 * @param v any value
 */
export function isCheckpoint(v: unknown): v is OrchestratorCheckpoint {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    Number.isInteger(o.owner_epoch) &&
    (o.owner_epoch as number) >= 1 &&
    typeof o.op_id === "string" &&
    o.op_id.length > 0 &&
    isStrings(o.completed_steps) &&
    isStrings(o.touched_files)
  );
}

/**
 * Turns a checkpoint into JSON text.
 * @param cp the checkpoint
 */
export function serializeCheckpoint(cp: OrchestratorCheckpoint): string {
  return JSON.stringify({
    owner_epoch: cp.owner_epoch,
    op_id: cp.op_id,
    completed_steps: cp.completed_steps,
    touched_files: cp.touched_files,
  });
}

/**
 * Reads JSON text into a checkpoint; throws when it does not match the schema.
 * @param text JSON text
 */
export function parseCheckpoint(text: string): OrchestratorCheckpoint {
  const v: unknown = JSON.parse(text);
  if (!isCheckpoint(v)) throw new Error("invalid orchestrator checkpoint");
  return {
    owner_epoch: v.owner_epoch,
    op_id: v.op_id,
    completed_steps: [...v.completed_steps],
    touched_files: [...v.touched_files],
  };
}

/** Holds one lease and its latest checkpoint; the single place writes are validated. */
export class LeaseStore {
  private lease: OrchestratorLease | null = null;
  private checkpoint: OrchestratorCheckpoint | null = null;

  /** The current lease, or null before the first acquire. */
  current(): OrchestratorLease | null {
    return this.lease ? { ...this.lease } : null;
  }

  /** A copy of the last accepted checkpoint, or null. */
  latest(): OrchestratorCheckpoint | null {
    return this.checkpoint ? parseCheckpoint(serializeCheckpoint(this.checkpoint)) : null;
  }

  /**
   * Takes over the lease for `ownerId`; the epoch grows by one, which fences every earlier owner.
   * @param ownerId the new owner
   */
  acquire(ownerId: string): OrchestratorLease {
    this.lease = { owner_id: ownerId, owner_epoch: (this.lease?.owner_epoch ?? 0) + 1 };
    return { ...this.lease };
  }

  /**
   * Saves a checkpoint written by `ownerId` under `epoch`. Rejected when the
   * epoch is not the current one or the writer is not the owner. The same
   * op_id written again by the owner is accepted without change (retry).
   * @param ownerId the writer
   * @param epoch the epoch the writer holds
   * @param cp the checkpoint without its epoch
   */
  write(ownerId: string, epoch: number, cp: Omit<OrchestratorCheckpoint, "owner_epoch">): LeaseWrite {
    if (!this.lease || epoch !== this.lease.owner_epoch) return { ok: false, reason: "stale_epoch" };
    if (ownerId !== this.lease.owner_id) return { ok: false, reason: "not_owner" };
    const full = { ...cp, owner_epoch: epoch };
    if (!isCheckpoint(full)) return { ok: false, reason: "invalid" };
    const same = this.checkpoint?.owner_epoch === epoch && this.checkpoint.op_id === full.op_id;
    if (!same) this.checkpoint = parseCheckpoint(serializeCheckpoint(full));
    return { ok: true, checkpoint: this.latest()! };
  }
}
