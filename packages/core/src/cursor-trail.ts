/**
 * The model cursor's recent paths, kept in memory for the desktop app to draw (view: packages/shared/src/cursor-trail.ts).
 * Only for showing: nothing about approvals, stopping or input reads it.
 */
import type { CursorPath, CursorTrailFrame, TrailPoint } from "@kesher/shared";

/** A path older than this is no longer handed out (the reader polls slowly until control is active). */
const KEEP_MS = 3000;
/** The most paths kept. */
const KEEP = 8;

/** A short ring of the latest cursor paths. */
export class CursorTrail {
  private readonly paths: Array<CursorPath & { at: number }> = [];
  private seq = 0;

  /**
   * Notes a path; one that goes nowhere is left out.
   *
   * @param kind - A move or a drag.
   * @param points - Start, waypoints and end, in screen pixels.
   * @param now - The time (ms).
   */
  add(kind: CursorPath["kind"], points: TrailPoint[], now = Date.now()): void {
    const first = points[0];
    if (!first || points.every((p) => p.x === first.x && p.y === first.y)) return;
    this.paths.push({ seq: ++this.seq, kind, points, at: now });
    if (this.paths.length > KEEP) this.paths.shift();
  }

  /**
   * The recent paths after a sequence number.
   *
   * @param after - The last one the reader has; above the newest (the server restarted): everything recent.
   * @param now - The time (ms).
   * @returns The newest sequence number and the paths, oldest first.
   */
  since(after: number, now = Date.now()): CursorTrailFrame {
    const from = after > this.seq ? 0 : after;
    const paths = this.paths.filter((p) => p.seq > from && now - p.at < KEEP_MS).map(({ seq, kind, points }) => ({ seq, kind, points }));
    return { seq: this.seq, paths };
  }
}
