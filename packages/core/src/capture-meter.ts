/**
 * Frame timing and bandwidth of remote control's live view, over a sliding window: the baseline the native capture
 * path is measured against (docs/REMOTE_CAPTURE.md, "What is measured"). The same rule as the Rust meter
 * (native/remote-capture/src/stats.rs). Nothing about the pictures themselves is kept: only times and sizes.
 */

/** A summary of the window. */
export interface CaptureSummary {
  /** Frames sent per second. */
  fps: number;
  /** Median and 95th-percentile time to capture (and encode) one frame, in ms. */
  p50Ms: number;
  p95Ms: number;
  /** Bandwidth in kbit/s. */
  kbps: number;
  /** This process's CPU use over the window, in % of one core. */
  cpuPct: number;
}

/** Frames of the last `windowMs`. */
export class CaptureMeter {
  private frames: Array<{ at: number; ms: number; bytes: number }> = [];
  private cpu: Array<{ at: number; us: number }> = [];

  /**
   * @param windowMs - How far back the summary looks.
   * @param cpuUs - Total CPU time of this process in µs (a test gives its own).
   */
  constructor(private readonly windowMs = 5000, private readonly cpuUs: () => number = () => { const u = process.cpuUsage(); return u.user + u.system; }) {}

  /**
   * Records one frame.
   *
   * @param at - When it was sent (ms, a clock that only goes forward).
   * @param ms - How long its capture (and encode) took.
   * @param bytes - Its size.
   */
  record(at: number, ms: number, bytes: number): void {
    this.frames.push({ at, ms, bytes });
    this.cpu.push({ at, us: this.cpuUs() });
    while (this.frames.length && at - this.frames[0]!.at > this.windowMs) this.frames.shift();
    while (this.cpu.length && at - this.cpu[0]!.at > this.windowMs) this.cpu.shift();
  }

  /** The window's numbers (all 0 with fewer than two frames, except the frame times). */
  summary(): CaptureSummary {
    const n = this.frames.length;
    if (!n) return { fps: 0, p50Ms: 0, p95Ms: 0, kbps: 0, cpuPct: 0 };
    const ms = this.frames.map((f) => f.ms).sort((a, b) => a - b);
    const pick = (q: number) => ms[Math.min(n - 1, Math.round(q * (n - 1)))]!;
    const r = (x: number) => Math.round(x * 10) / 10;
    if (n === 1) return { fps: 0, p50Ms: r(pick(0.5)), p95Ms: r(pick(0.95)), kbps: 0, cpuPct: 0 };
    const span = Math.max(1, this.frames[n - 1]!.at - this.frames[0]!.at);
    // Rates over the span between the first and last frame: the first frame's bytes were sent before it.
    const bytes = this.frames.slice(1).reduce((s, f) => s + f.bytes, 0);
    const cpu = this.cpu.length > 1 ? (this.cpu[this.cpu.length - 1]!.us - this.cpu[0]!.us) / 1000 / span : 0;
    return { fps: r(((n - 1) * 1000) / span), p50Ms: r(pick(0.5)), p95Ms: r(pick(0.95)), kbps: Math.round((bytes * 8) / span), cpuPct: r(cpu * 100) };
  }
}
