import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

/**
 * A stable, order-independent fingerprint of a page layout: the set of
 * interactive elements (tag, role, accessible name, href) as seen by the
 * browser tools. Two snapshots with the same fingerprint are treated as the
 * same layout, so a verified element target can be replayed without asking
 * the LLM again.
 */
export function layoutHash(elements: readonly string[]): string {
  const sorted = [...elements].sort();
  return createHash("sha256").update(sorted.join("\n")).digest("hex");
}

/** One verified element target: how to reach an element on a layout. */
export interface CachedTarget {
  /** The layout fingerprint this target was verified against. */
  layoutHash: string;
  /** The page URL the target was verified on. */
  url: string;
  /** The action kind, e.g. "click", "type", "select". */
  action: string;
  /** The element's accessible name (or visible text) at verification time. */
  name: string;
  /** The element's role, e.g. "button", "textbox", "link". */
  role: string;
  /** The element's href, when it has one. */
  href?: string;
  /** How many times this target has been replayed from the cache. */
  hits: number;
  /** When the target was last replayed (epoch ms). */
  lastUsedAt: number;
}

interface TargetRow {
  layout_hash: string;
  url: string;
  action: string;
  name: string;
  role: string;
  href: string | null;
  hits: number;
  last_used_at: number;
  seq: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS browser_action_cache (
  layout_hash TEXT NOT NULL,
  url TEXT NOT NULL,
  action TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  href TEXT,
  hits INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (layout_hash, url, action, name, role)
);
CREATE INDEX IF NOT EXISTS idx_browser_action_cache_layout
  ON browser_action_cache (layout_hash);
`;

/**
 * A local SQLite cache of verified element targets, keyed by layout hash.
 * A hit means the page layout is unchanged, so the stored target can be
 * replayed without another LLM call. Use an in-memory database with
 * `new LayoutHashCache(":memory:")` in tests.
 */
export class LayoutHashCache {
  private readonly db: DatabaseSync;

  constructor(path: string = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  /** A monotonically increasing sequence number for stable recency ordering. */
  private nextSeq(): number {
    const row = this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM browser_action_cache")
      .get() as { m: number };
    return row.m + 1;
  }

  /** Record a verified target for a layout. Re-recording bumps its hit count. */
  record(
    layout: readonly string[],
    url: string,
    action: string,
    name: string,
    role: string,
    href?: string,
  ): CachedTarget {
    const hash = layoutHash(layout);
    const now = Date.now();
    const existing = this.lookup(hash, url, action, name, role);
    const seq = this.nextSeq();
    this.db
      .prepare(
        `INSERT INTO browser_action_cache
           (layout_hash, url, action, name, role, href, hits, last_used_at, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(layout_hash, url, action, name, role) DO UPDATE SET
           href = excluded.href,
           hits = hits + 1,
           last_used_at = excluded.last_used_at,
           seq = excluded.seq`,
      )
      .run(hash, url, action, name, role, href ?? null, existing ? existing.hits + 1 : 0, now, seq);
    return {
      layoutHash: hash,
      url,
      action,
      name,
      role,
      ...(href !== undefined ? { href } : {}),
      hits: existing ? existing.hits + 1 : 0,
      lastUsedAt: now,
    };
  }

  /**
   * Look up a verified target for a layout. Returns the target only when the
   * layout fingerprint matches exactly, so a changed page never replays a
   * stale element. A hit bumps the stored hit count and last-used time.
   */
  lookup(
    hash: string,
    url: string,
    action: string,
    name: string,
    role: string,
  ): CachedTarget | undefined {
    const row = this.db
      .prepare(
        `SELECT layout_hash, url, action, name, role, href, hits, last_used_at, seq
         FROM browser_action_cache
         WHERE layout_hash = ? AND url = ? AND action = ? AND name = ? AND role = ?
         LIMIT 1`,
      )
      .get(hash, url, action, name, role) as TargetRow | undefined;
    if (!row) return undefined;
    const now = Date.now();
    const seq = this.nextSeq();
    this.db
      .prepare(
        `UPDATE browser_action_cache
         SET hits = hits + 1, last_used_at = ?, seq = ?
         WHERE layout_hash = ? AND url = ? AND action = ? AND name = ? AND role = ?`,
      )
      .run(now, seq, hash, url, action, name, role);
    return {
      layoutHash: row.layout_hash,
      url: row.url,
      action: row.action,
      name: row.name,
      role: row.role,
      ...(row.href !== null ? { href: row.href } : {}),
      hits: row.hits + 1,
      lastUsedAt: now,
    };
  }

  /** All verified targets for a layout, most recently used first. */
  forLayout(hash: string): CachedTarget[] {
    const rows = this.db
      .prepare(
        `SELECT layout_hash, url, action, name, role, href, hits, last_used_at
         FROM browser_action_cache
         WHERE layout_hash = ?
         ORDER BY last_used_at DESC, hits DESC`,
      )
      .all(hash) as TargetRow[];
    return rows.map((row) => ({
      layoutHash: row.layout_hash,
      url: row.url,
      action: row.action,
      name: row.name,
      role: row.role,
      ...(row.href !== null ? { href: row.href } : {}),
      hits: row.hits,
      lastUsedAt: row.last_used_at,
    }));
  }

  /** Drop every cached target for a layout (e.g. after the page changed). */
  invalidate(hash: string): number {
    const result = this.db
      .prepare("DELETE FROM browser_action_cache WHERE layout_hash = ?")
      .run(hash);
    return Number(result.changes);
  }

  /** Number of cached targets. */
  size(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM browser_action_cache")
      .get() as { n: number };
    return row.n;
  }

  close(): void {
    this.db.close();
  }
}
