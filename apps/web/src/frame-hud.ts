/**
 * Frame-time HUD: measures the time between animation frames (requestAnimationFrame) and shows and logs their
 * p50/p95/p99, so a slow page can be measured, not guessed. Off by default; `?perf=1` in the address (or
 * `localStorage["kesher.perfHud"] = "1"`) turns it on.
 */

/** How many frame times the HUD keeps (the newest ones). */
export const FRAME_WINDOW = 600;

/** How often the HUD writes its `[perf] frame` line to the console. */
export const FRAME_LOG_EVERY_MS = 10_000;

/** A gap longer than this (ms) is a hidden tab or a sleep, not a slow frame: it is left out. */
const MAX_FRAME_MS = 1000;

/**
 * The p50/p95/p99 of a list of frame times (nearest rank).
 *
 * @param samples - Frame times in ms (not changed).
 * @returns The three percentiles in ms (0 for an empty list) and the sample count.
 */
export function framePercentiles(samples: readonly number[]): { p50: number; p95: number; p99: number; count: number } {
  if (samples.length === 0) return { p50: 0, p95: 0, p99: 0, count: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
  return { p50: at(50), p95: at(95), p99: at(99), count: sorted.length };
}

/**
 * The HUD's text and console line.
 *
 * @param s - The percentiles from {@link framePercentiles}.
 * @returns `[perf] frame p50=16.7ms p95=33.3ms p99=50.0ms n=600`.
 */
export function frameLine(s: { p50: number; p95: number; p99: number; count: number }): string {
  return `[perf] frame p50=${s.p50.toFixed(1)}ms p95=${s.p95.toFixed(1)}ms p99=${s.p99.toFixed(1)}ms n=${s.count}`;
}

/**
 * Keeps the newest frame times in a ring (no new array per frame).
 *
 * @example
 * const r = new FrameRing(3);
 * r.push(16); r.push(17);
 * framePercentiles(r.values());
 */
export class FrameRing {
  private readonly buf: Float64Array;
  private next = 0;
  private size = 0;

  /** @param capacity - How many frame times it keeps. */
  constructor(capacity = FRAME_WINDOW) {
    this.buf = new Float64Array(capacity);
  }

  /**
   * Adds one frame time; a gap over 1 s (hidden tab, sleep) or a bad value is dropped.
   *
   * @param ms - The time since the previous frame.
   */
  push(ms: number): void {
    if (!(ms > 0) || ms > MAX_FRAME_MS) return;
    this.buf[this.next] = ms;
    this.next = (this.next + 1) % this.buf.length;
    this.size = Math.min(this.size + 1, this.buf.length);
  }

  /** The kept frame times (oldest order is not kept). */
  values(): number[] {
    return Array.from(this.buf.subarray(0, this.size));
  }
}

/**
 * Starts the HUD: a small corner box with p50/p95/p99 (updated once a second) and a console line every 10 s.
 *
 * @returns A function that stops it and removes the box.
 */
export function startFrameHud(): () => void {
  const ring = new FrameRing();
  const box = document.createElement("div");
  box.setAttribute("aria-hidden", "true");
  box.style.cssText = "position:fixed;bottom:4px;inset-inline-start:4px;z-index:2147483647;padding:2px 6px;border-radius:4px;background:rgba(0,0,0,.7);color:#fff;font:11px/1.4 monospace;pointer-events:none;direction:ltr";
  document.body.appendChild(box);
  let last = 0;
  let raf = 0;
  const tick = (now: number) => {
    if (last) ring.push(now - last);
    last = now;
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  const show = setInterval(() => {
    box.textContent = frameLine(framePercentiles(ring.values())).replace("[perf] ", "");
  }, 1000);
  const log = setInterval(() => {
    const s = framePercentiles(ring.values());
    if (s.count > 0) console.info(frameLine(s));
  }, FRAME_LOG_EVERY_MS);
  return () => {
    cancelAnimationFrame(raf);
    clearInterval(show);
    clearInterval(log);
    box.remove();
  };
}
