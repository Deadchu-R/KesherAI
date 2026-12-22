/**
 * A local SQLite cache of verified element targets, keyed by a hash of the page layout (the screenshot) and the
 * query. A repeat action on a layout seen before replays the stored point and skips the vision model call.
 */
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

/** A stored target: a point and the optional box, in the picture's pixels. */
export interface CachedTarget {
  x: number;
  y: number;
  box?: [number, number, number, number];
}

/**
 * Hash of a layout: the picture's bytes and size.
 *
 * @param png - The screenshot.
 * @param width - Its width in pixels.
 * @param height - Its height in pixels.
 * @returns A hex digest.
 */
export function layoutHash(png: Buffer, width: number, height: number): string {
  return createHash("sha256").update(`${width}x${height}:`).update(png).digest("hex");
}

/** Layout-hash → element target store (SQLite; pass ":memory:" in tests). */
export class LayoutActionCache {
  private readonly db: DatabaseSync;

  /**
   * @param file - The database file, or ":memory:".
   */
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS layout_actions (layout TEXT NOT NULL, query TEXT NOT NULL, x REAL NOT NULL, y REAL NOT NULL, box TEXT, hits INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL, PRIMARY KEY (layout, query))",
    );
  }

  /**
   * @param layout - A {@link layoutHash}.
   * @param query - What was looked for.
   * @returns The stored target, or undefined.
   */
  get(layout: string, query: string): CachedTarget | undefined {
    const row = this.db.prepare("SELECT x, y, box FROM layout_actions WHERE layout = ? AND query = ?").get(layout, query) as { x: number; y: number; box: string | null } | undefined;
    if (!row) return undefined;
    this.db.prepare("UPDATE layout_actions SET hits = hits + 1 WHERE layout = ? AND query = ?").run(layout, query);
    return { x: row.x, y: row.y, ...(row.box ? { box: JSON.parse(row.box) as CachedTarget["box"] } : {}) };
  }

  /**
   * Stores a verified target.
   *
   * @param layout - A {@link layoutHash}.
   * @param query - What was looked for.
   * @param t - The target.
   * @param now - The clock (tests).
   */
  set(layout: string, query: string, t: CachedTarget, now: number = Date.now()): void {
    this.db
      .prepare("INSERT OR REPLACE INTO layout_actions (layout, query, x, y, box, hits, updated) VALUES (?, ?, ?, ?, ?, 0, ?)")
      .run(layout, query, t.x, t.y, t.box ? JSON.stringify(t.box) : null, now);
  }

  /**
   * Drops a target that turned out wrong.
   *
   * @param layout - A {@link layoutHash}.
   * @param query - What was looked for.
   */
  delete(layout: string, query: string): void {
    this.db.prepare("DELETE FROM layout_actions WHERE layout = ? AND query = ?").run(layout, query);
  }

  /** Closes the database. */
  close(): void {
    this.db.close();
  }
}
