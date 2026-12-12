/**
 * App memories store (task r-20261206-102): user-managed memories with categories, pinning,
 * exclusion rules, and token budget tracking. Backed by SQLite through `node:sqlite`.
 *
 * Unlike the auto-filed MemoryStore (topics/facts), app_memories are explicitly added,
 * edited, pinned and deleted by the user on the Memory page. They support category filters,
 * exclusion rules (never send to model), and a per-chat pause toggle.
 */

import { DatabaseSync } from "node:sqlite";

/** One app memory row. */
export interface AppMemoryRow {
  id: number;
  /** Category label (e.g. "Work", "Preferences", "Project"). */
  category: string;
  /** The memory text. */
  text: string;
  /** Pinned memories always appear first. */
  pinned: boolean;
  /** Excluded memories are never sent to the model. */
  excluded: boolean;
  /** Per-chat pause: when true, this memory is skipped for the current chat only. */
  pausedForChat: string | null;
  /** Estimated token count (updated on write). */
  tokens: number;
  /** Created at (ms since 1970). */
  createdAt: number;
  /** Last updated at (ms since 1970). */
  updatedAt: number;
}

/** Filter options for listing app memories. */
export interface AppMemoryFilter {
  category?: string;
  pinned?: boolean;
  excluded?: boolean;
  search?: string;
}

/** Summary stats for the token budget meter. */
export interface AppMemoryStats {
  total: number;
  active: number;
  excluded: number;
  pinned: number;
  totalTokens: number;
  activeTokens: number;
  categories: string[];
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS app_memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL DEFAULT 'General',
  text TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  excluded INTEGER NOT NULL DEFAULT 0,
  paused_for_chat TEXT,
  tokens INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)`;

/**
 * Rough token estimate: ~4 chars per token for mixed Hebrew/English text.
 *
 * @param text - The memory text.
 * @returns Estimated token count.
 */
function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/** The app memories database. */
export class AppMemoriesDb {
  private readonly db: DatabaseSync;

  /**
   * Opens (or creates) the database and ensures the schema exists.
   *
   * @param file - The SQLite file path (`:memory:` for tests).
   * @param now - Injectable clock for tests.
   */
  constructor(
    file: string,
    private readonly now: () => number = Date.now,
  ) {
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
  }

  /** Lists all memories matching the filter, pinned first, then by updatedAt desc. */
  list(filter: AppMemoryFilter = {}): AppMemoryRow[] {
    const conditions: string[] = [];
    const params: Array<string | number | null> = [];
    if (filter.category) {
      conditions.push("category = ?");
      params.push(filter.category);
    }
    if (filter.pinned !== undefined) {
      conditions.push("pinned = ?");
      params.push(filter.pinned ? 1 : 0);
    }
    if (filter.excluded !== undefined) {
      conditions.push("excluded = ?");
      params.push(filter.excluded ? 1 : 0);
    }
    if (filter.search) {
      conditions.push("text LIKE ?");
      params.push(`%${filter.search}%`);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const sql = `SELECT id, category, text, pinned, excluded, paused_for_chat, tokens, created_at, updated_at FROM app_memories ${where} ORDER BY pinned DESC, updated_at DESC`;
    const rows = this.db.prepare(sql).all(...params) as Array<{
      id: number; category: string; text: string; pinned: number; excluded: number;
      paused_for_chat: string | null; tokens: number; created_at: number; updated_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id, category: r.category, text: r.text, pinned: r.pinned === 1,
      excluded: r.excluded === 1, pausedForChat: r.paused_for_chat,
      tokens: r.tokens, createdAt: r.created_at, updatedAt: r.updated_at,
    }));
  }

  /** Returns summary stats for the token budget meter. */
  stats(): AppMemoryStats {
    const rows = this.db.prepare(
      "SELECT category, pinned, excluded, tokens FROM app_memories"
    ).all() as Array<{ category: string; pinned: number; excluded: number; tokens: number }>;
    const cats = new Set<string>();
    let totalTokens = 0, activeTokens = 0, excluded = 0, pinned = 0;
    for (const r of rows) {
      cats.add(r.category);
      totalTokens += r.tokens;
      if (r.excluded === 1) excluded++;
      else activeTokens += r.tokens;
      if (r.pinned === 1) pinned++;
    }
    return {
      total: rows.length, active: rows.length - excluded, excluded, pinned,
      totalTokens, activeTokens, categories: [...cats].sort(),
    };
  }

  /** Adds a new memory. Returns its id. */
  add(category: string, text: string): number {
    const t = this.now();
    const tokens = estimateTokens(text);
    const result = this.db.prepare(
      "INSERT INTO app_memories (category, text, tokens, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
    ).run(category || "General", text, tokens, t, t);
    return Number(result.lastInsertRowid);
  }

  /** Updates a memory's text and/or category. Recalculates tokens. */
  update(id: number, changes: { category?: string; text?: string }): boolean {
    const existing = this.db.prepare("SELECT category, text FROM app_memories WHERE id = ?").get(id) as { category: string; text: string } | undefined;
    if (!existing) return false;
    const cat = changes.category ?? existing.category;
    const txt = changes.text ?? existing.text;
    const tokens = estimateTokens(txt);
    this.db.prepare(
      "UPDATE app_memories SET category = ?, text = ?, tokens = ?, updated_at = ? WHERE id = ?"
    ).run(cat, txt, tokens, this.now(), id);
    return true;
  }

  /** Toggles the pinned state. */
  setPinned(id: number, pinned: boolean): boolean {
    const r = this.db.prepare("UPDATE app_memories SET pinned = ?, updated_at = ? WHERE id = ?")
      .run(pinned ? 1 : 0, this.now(), id);
    return r.changes > 0;
  }

  /** Toggles the excluded state. */
  setExcluded(id: number, excluded: boolean): boolean {
    const r = this.db.prepare("UPDATE app_memories SET excluded = ?, updated_at = ? WHERE id = ?")
      .run(excluded ? 1 : 0, this.now(), id);
    return r.changes > 0;
  }

  /** Sets or clears the per-chat pause for a memory. */
  setPausedForChat(id: number, chatId: string | null): boolean {
    const r = this.db.prepare("UPDATE app_memories SET paused_for_chat = ?, updated_at = ? WHERE id = ?")
      .run(chatId, this.now(), id);
    return r.changes > 0;
  }

  /** Deletes a memory. */
  remove(id: number): boolean {
    const r = this.db.prepare("DELETE FROM app_memories WHERE id = ?").run(id);
    return r.changes > 0;
  }

  /** Closes the database (tests and shutdown). */
  close(): void {
    this.db.close();
  }
}