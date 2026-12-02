/**
 * Hybrid Logical Clock (HLC) for deterministic ordering of offline edits
 * across PC and phone. Combines physical time with a logical counter to
 * guarantee total order even when wall clocks disagree.
 */

export interface HlcTimestamp {
  /** Milliseconds since Unix epoch (wall-clock component). */
  wallMs: number;
  /** Logical counter, breaks ties when wallMs is equal. */
  counter: number;
  /** Node id that generated this timestamp (e.g. device id). */
  nodeId: string;
}

/**
 * Stateful Hybrid Logical Clock.
 * Maintains the last timestamp so each call to `tick()` produces a
 * strictly greater one, even if the wall clock stalls or goes backwards.
 */
export class HybridLogicalClock {
  private last: HlcTimestamp | null;
  readonly nodeId: string;

  constructor(nodeId: string, seed?: HlcTimestamp) {
    this.nodeId = nodeId;
    this.last = seed ?? null;
  }

  /** Generate the next local timestamp. Always > any previous tick(). */
  tick(nowMs?: number): HlcTimestamp {
    const wall = nowMs ?? Date.now();
    if (!this.last) {
      this.last = { wallMs: wall, counter: 0, nodeId: this.nodeId };
    } else if (wall > this.last.wallMs) {
      this.last = { wallMs: wall, counter: 0, nodeId: this.nodeId };
    } else {
      // Wall clock stalled or went backwards: bump counter
      this.last = { wallMs: this.last.wallMs, counter: this.last.counter + 1, nodeId: this.nodeId };
    }
    return this.last;
  }

  /** Merge a received remote timestamp into local state, returning a new timestamp > both. */
  merge(remote: HlcTimestamp, nowMs?: number): HlcTimestamp {
    const wall = nowMs ?? Date.now();
    const prev = this.last;
    let newWall = Math.max(wall, remote.wallMs);
    let newCounter = 0;
    if (prev) newWall = Math.max(newWall, prev.wallMs);

    if (prev && newWall === prev.wallMs && newWall === remote.wallMs) {
      newCounter = Math.max(prev.counter, remote.counter) + 1;
    } else if (prev && newWall === prev.wallMs) {
      newCounter = prev.counter + 1;
    } else if (newWall === remote.wallMs) {
      newCounter = remote.counter + 1;
    }

    this.last = { wallMs: newWall, counter: newCounter, nodeId: this.nodeId };
    return this.last;
  }

  /** The most recent timestamp produced by this clock, or null if never ticked. */
  peek(): HlcTimestamp | null {
    return this.last;
  }

  /** Compare two HLC timestamps. Negative if a < b, positive if a > b, 0 if equal. */
  static compare(a: HlcTimestamp, b: HlcTimestamp): number {
    if (a.wallMs !== b.wallMs) return a.wallMs - b.wallMs;
    if (a.counter !== b.counter) return a.counter - b.counter;
    return a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0;
  }
}

/** Serialize an HLC timestamp to a sortable string. */
export function hlcToString(ts: HlcTimestamp): string {
  const wall = ts.wallMs.toString(16).padStart(12, '0');
  const ctr = ts.counter.toString(16).padStart(8, '0');
  return `${wall}-${ctr}-${ts.nodeId}`;
}

/** Parse an HLC timestamp from its string form. */
export function hlcFromString(s: string): HlcTimestamp {
  const idx1 = s.indexOf('-');
  const idx2 = s.indexOf('-', idx1 + 1);
  if (idx1 < 0 || idx2 < 0) throw new Error(`Invalid HLC string: ${s}`);
  return {
    wallMs: parseInt(s.slice(0, idx1), 16),
    counter: parseInt(s.slice(idx1 + 1, idx2), 16),
    nodeId: s.slice(idx2 + 1),
  };
}

/** Convenience wrapper around HybridLogicalClock.compare. */
export function hlcCompare(a: HlcTimestamp, b: HlcTimestamp): number {
  return HybridLogicalClock.compare(a, b);
}