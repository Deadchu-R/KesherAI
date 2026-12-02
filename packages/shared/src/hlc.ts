/**
 * Hybrid Logical Clock (HLC) for PC-to-phone sync.
 *
 * Each timestamp is a pair `(physical, counter)` where `physical` is milliseconds since epoch and `counter` breaks
 * ties when two events share the same physical time. On send, the sender increments its own clock; on receive, it
 * merges with the remote's clock so that causality is preserved even when devices are offline and reconnect later.
 *
 * The wire format is a single string `"pppppppp-cccc-dddd"` (physical zero-padded to 8 hex digits, counter and device
 * id each 4 hex digits). Device ids are assigned externally (one per device); this module never picks them.
 *
 * References: Kulkarni et al., "Logical Physical Clocks and Consistent Snapshots in Globally Distributed Databases"
 * (2014); docs/RESEARCH_LOG.md entry "Algorithms for offline-first sync" (2026-12-01).
 */

const HEX_PHYS = 8;
const HEX_COUNTER = 4;
const HEX_DEVICE = 4;
const MAX_COUNTER = 0xffff;
const HLC_RE = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})$/;

export interface Hlc {
  /** Milliseconds since epoch. */
  readonly phys: number;
  /** Monotonic counter within the same physical tick. */
  readonly counter: number;
  /** The device that minted this timestamp. */
  readonly deviceId: number;
}

export interface HlcClock {
  /** The current HLC of this device. Read only through {@link now} / {@link tick} / {@link update}. */
  readonly current: Hlc;
  /** Mint a new timestamp for a local event. */
  now(): Hlc;
  /**
   * Increment the logical clock by one tick without consulting physical time. Use when the caller needs a
   * guaranteed-monotonic stamp that depends only on prior local events (e.g. sequencing mutations in an outbox).
   */
  tick(): Hlc;
  /** Merge with a timestamp received from another device and return the resulting local timestamp. */
  update(remote: Hlc): Hlc;
}

/** Serializes an HLC to its wire form. */
export function hlcToString(h: Hlc): string {
  return `${toHex(h.phys, HEX_PHYS)}-${toHex(h.counter, HEX_COUNTER)}-${toHex(h.deviceId, HEX_DEVICE)}`;
}

/** Parses a wire-form HLC. Returns undefined on bad input rather than throwing. */
export function hlcFromString(s: unknown): Hlc | undefined {
  if (typeof s !== "string") return undefined;
  const m = HLC_RE.exec(s);
  if (!m) return undefined;
  return { phys: parseInt(m[1]!, 16), counter: parseInt(m[2]!, 16), deviceId: parseInt(m[3]!, 16) };
}

/** Total order over HLCs: physical first, then counter, then device id. Deterministic across devices. */
export function compareHlc(a: Hlc, b: Hlc): number {
  if (a.phys !== b.phys) return a.phys < b.phys ? -1 : 1;
  if (a.counter !== b.counter) return a.counter < b.counter ? -1 : 1;
  if (a.deviceId !== b.deviceId) return a.deviceId < b.deviceId ? -1 : 1;
  return 0;
}

/**
 * Creates a new HLC clock for one device.
 *
 * @param deviceId - A stable numeric id for this device (0..65535). Assigned by the caller.
 * @param getPhysicalMs - Source of physical time; defaults to `Date.now`. Inject a fake in tests to force ties.
 */
export function createHlcClock(deviceId: number, getPhysicalMs: () => number = Date.now): HlcClock {
  if (!Number.isInteger(deviceId) || deviceId < 0 || deviceId > MAX_COUNTER) {
    throw new RangeError(`deviceId must be an integer in [0, ${MAX_COUNTER}], got ${String(deviceId)}`);
  }
  let state: Hlc = { phys: 0, counter: 0, deviceId };

  const next = (): Hlc => {
    const pt = Math.max(getPhysicalMs(), state.phys);
    const counter = pt === state.phys ? state.counter + 1 : 0;
    if (counter > MAX_COUNTER) {
      // Counter overflow at the same physical tick: advance physical by 1 ms and reset. In practice this cannot
      // happen at human scale; guarding keeps the invariant that counter fits 4 hex digits.
      state = { phys: pt + 1, counter: 0, deviceId };
    } else {
      state = { phys: pt, counter, deviceId };
    }
    return state;
  };

  return {
    get current() {
      return state;
    },
    now() {
      return next();
    },
    tick() {
      const counter = state.counter + 1;
      if (counter > MAX_COUNTER) {
        state = { phys: state.phys + 1, counter: 0, deviceId };
      } else {
        state = { phys: state.phys, counter, deviceId };
      }
      return state;
    },
    update(remote: Hlc) {
      const pt = Math.max(getPhysicalMs(), state.phys, remote.phys);
      let counter = 0;
      if (pt === state.phys && pt === remote.phys) counter = Math.max(state.counter, remote.counter) + 1;
      else if (pt === state.phys) counter = state.counter + 1;
      else if (pt === remote.phys) counter = remote.counter + 1;
      if (counter > MAX_COUNTER) {
        state = { phys: pt + 1, counter: 0, deviceId };
      } else {
        state = { phys: pt, counter, deviceId };
      }
      return state;
    },
  };
}

function toHex(n: number, width: number): string {
  // JS bitwise ops truncate to 32 bits; physical ms exceeds that. Use BigInt masking so the full 8-hex-digit
  // physical field round-trips correctly.
  const bits = BigInt(width * 4);
  const mask = (1n << bits) - 1n;
  return (BigInt(n) & mask).toString(16).padStart(width, "0");
}