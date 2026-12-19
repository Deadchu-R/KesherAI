import type { DatabaseSync } from "node:sqlite";

/** The discovery sources that share the catalog index. */
export type CatalogKind = "connector" | "app" | "skill" | "local-model";

/** Bilingual display metadata with source-provided trust and runtime badge values. */
export interface CatalogEntry {
  kind: CatalogKind;
  id: string;
  titleEn: string;
  titleHe: string;
  descriptionEn: string;
  descriptionHe: string;
  trustBadge: string;
  runtimeBadge: string;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS catalog_entries (
    rowid INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('connector', 'app', 'skill', 'local-model')),
    id TEXT NOT NULL,
    title_en TEXT NOT NULL,
    title_he TEXT NOT NULL,
    description_en TEXT NOT NULL,
    description_he TEXT NOT NULL,
    trust_badge TEXT NOT NULL,
    runtime_badge TEXT NOT NULL,
    UNIQUE (kind, id)
  ) STRICT;

  CREATE VIRTUAL TABLE IF NOT EXISTS catalog_fts USING fts5(
    title_en, title_he, description_en, description_he, trust_badge, runtime_badge,
    content='catalog_entries', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
  );

  CREATE TRIGGER IF NOT EXISTS catalog_entries_insert AFTER INSERT ON catalog_entries BEGIN
    INSERT INTO catalog_fts(rowid, title_en, title_he, description_en, description_he, trust_badge, runtime_badge)
    VALUES (new.rowid, new.title_en, new.title_he, new.description_en, new.description_he, new.trust_badge, new.runtime_badge);
  END;

  CREATE TRIGGER IF NOT EXISTS catalog_entries_delete AFTER DELETE ON catalog_entries BEGIN
    INSERT INTO catalog_fts(catalog_fts, rowid, title_en, title_he, description_en, description_he, trust_badge, runtime_badge)
    VALUES ('delete', old.rowid, old.title_en, old.title_he, old.description_en, old.description_he, old.trust_badge, old.runtime_badge);
  END;

  CREATE TRIGGER IF NOT EXISTS catalog_entries_update AFTER UPDATE ON catalog_entries BEGIN
    INSERT INTO catalog_fts(catalog_fts, rowid, title_en, title_he, description_en, description_he, trust_badge, runtime_badge)
    VALUES ('delete', old.rowid, old.title_en, old.title_he, old.description_en, old.description_he, old.trust_badge, old.runtime_badge);
    INSERT INTO catalog_fts(rowid, title_en, title_he, description_en, description_he, trust_badge, runtime_badge)
    VALUES (new.rowid, new.title_en, new.title_he, new.description_en, new.description_he, new.trust_badge, new.runtime_badge);
  END;
`;

/**
 * Initializes the discovery catalog on an open SQLite connection with FTS5 support.
 * @param db - The SQLite connection, owned by the caller.
 */
export function createCatalogIndex(db: DatabaseSync) {
  db.exec("SAVEPOINT catalog_schema");
  try {
    db.exec(SCHEMA);
    db.exec("RELEASE catalog_schema");
  } catch (err) {
    db.exec("ROLLBACK TO catalog_schema; RELEASE catalog_schema");
    throw err;
  }

  const upsert = db.prepare(`
    INSERT INTO catalog_entries (kind, id, title_en, title_he, description_en, description_he, trust_badge, runtime_badge)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (kind, id) DO UPDATE SET
      title_en = excluded.title_en, title_he = excluded.title_he,
      description_en = excluded.description_en, description_he = excluded.description_he,
      trust_badge = excluded.trust_badge, runtime_badge = excluded.runtime_badge
  `);
  const remove = db.prepare("DELETE FROM catalog_entries WHERE kind = ? AND id = ?");
  const search = db.prepare(`
    WITH matches AS MATERIALIZED (
      SELECT rowid, bm25(catalog_fts, 5.0, 5.0, 1.0, 1.0, 1.0, 1.0) AS score
      FROM catalog_fts
      WHERE catalog_fts MATCH ?
      ORDER BY score, rowid
      LIMIT 50
    )
    SELECT entry.kind, entry.id, entry.title_en AS titleEn, entry.title_he AS titleHe,
           entry.description_en AS descriptionEn, entry.description_he AS descriptionHe,
           entry.trust_badge AS trustBadge, entry.runtime_badge AS runtimeBadge
    FROM matches JOIN catalog_entries AS entry ON entry.rowid = matches.rowid
    ORDER BY matches.score, matches.rowid
  `);

  return {
    /**
     * Inserts or updates an entry and its search terms together.
     * @param entry - Public catalog metadata, identified by kind and source ID.
     */
    upsert(entry: CatalogEntry): void {
      upsert.run(entry.kind, entry.id, entry.titleEn, entry.titleHe, entry.descriptionEn, entry.descriptionHe,
        entry.trustBadge, entry.runtimeBadge);
    },
    /**
     * Removes an entry and its search terms.
     * @param kind - Catalog item kind.
     * @param id - Stable ID within the kind.
     */
    remove(kind: CatalogKind, id: string): void {
      remove.run(kind, id);
    },
    /**
     * Returns up to 50 ranked entries matching all words across the catalog metadata.
     * @param query - Plain text in English, Hebrew, or both.
     */
    search(query: string): CatalogEntry[] {
      const words = query.match(/[\p{L}\p{N}\p{Co}]+/gu);
      if (!words) return [];
      const expression = words.map((word) => `"${word}"`).join(" ");
      return search.all(expression) as unknown as CatalogEntry[];
    },
  };
}
