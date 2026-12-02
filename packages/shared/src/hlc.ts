/**
 * Hybrid Logical Clock (HLC) for deterministic ordering of offline edits
 * across PC and phone. Combines physical wall time with a logical counter
 * to guarantee total ordering even when clocks disagree.
 */

export interface HlcTimestamp {
  /** Milliseconds since Unix epoch (wall clock component). */
  wallMs: number;
  /** Logical counter to break ties when wallMs is equal. */
  counter: number;
  /** Node identifier to distinguish concurrent events on different devices. */
  nodeId: string;
}

/**
 * Compare two HLC timestamps deterministically.
 * Returns negative if a < b, positive if a > b, zero if equal.
 * Order: wallMs → counter → nodeId (lexicographic).
 */
export function compareHlc(a: HlcTimestamp, b: HlcTimestamp): number {
  if (a.wallMs !== b.wallMs) return a.wallMs - b.wallMs;
  if (a.counter !== b.counter) return a.counter - b.counter;
  if (a.nodeId < b.nodeId) return -1;
  if (a.nodeId > b.nodeId) return 1;
  return 0;
}

/**
 * Serialize an HLC timestamp to a sortable string.
 * Format ensures lexicographic order matches compareHlc.
 */
export function hlcToString(ts: HlcTimestamp): string {
  const wall = ts.wallMs.toString().padStart(13, '0');
  const ctr = ts.counter.toString().padStart(6, '0');
  return `${wall}-${ctr}-${ts.nodeId}`;
}

/**
 * Parse an HLC timestamp from its string representation.
 */
export function hlcFromString(s: string): HlcTimestamp {
  const firstDash = s.indexOf('-');
  const secondDash = s.indexOf('-', firstDash + 1);
  if (firstDash === -1 || secondDash === -1) {
    throw new Error(`Invalid HLC string: ${s}`);
  }
  return {
    wallMs: Number(s.slice(0, firstDash)),
    counter: Number(s.slice(firstDash + 1, secondDash)),
    nodeId: s.slice(secondDash + 1),
  };
}

/**
 * Hybrid Logical Clock instance that maintains monotonicity.
 * Each node holds one HLC; tick() produces the next timestamp.
 */
export class HybridLogicalClock {
  private wallMs: number;
  private counter: number;
  private readonly nodeId: string;
  private readonly getNow: () => number;

  constructor(nodeId: string, getNow?: () => number) {
    this.nodeId = nodeId;
    this.wallMs = 0;
    this.counter = 0;
    this.getNow = getNow ?? Date.now;
  }

  /** Return the current timestamp without advancing. */
  now(): HlcTimestamp {
    return { wallMs: this.wallMs, counter: this.counter, nodeId: this.nodeId };
  }

  /**
   * Advance the clock and return the new timestamp.
   * Guarantees the returned timestamp is strictly greater than any
   * previously returned or received timestamp.
   */
  tick(): HlcTimestamp {
    const physical = this.getNow();
    if (physical > this.wallMs) {
      this.wallMs = physical;
      this.counter = 0;
    } else {
      this.counter += 1;
    }
    return { wallMs: this.wallMs, counter: this.counter, nodeId: this.nodeId };
  }

  /**
   * Receive a remote timestamp and merge it into local state.
   * Ensures subsequent tick() calls produce timestamps greater than
   * both the local and remote timestamps.
   */
  receive(remote: HlcTimestamp): void {
    const physical = this.getNow();
    if (physical > this.wallMs && physical > remote.wallMs) {
      this.wallMs = physical;
      this.counter = 0;
    } else if (remote.wallMs > this.wallMs) {
      this.wallMs = remote.wallMs;
      this.counter = remote.counter + 1;
    } else if (remote.wallMs === this.wallMs) {
      this.counter = Math.max(this.counter, remote.counter) + 1;
    }
    // If physical <= this.wallMs and remote.wallMs < this.wallMs, no change needed.
  }
}