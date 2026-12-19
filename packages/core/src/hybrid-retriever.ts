/**
 * Hybrid search: a single-query SQLite retriever with Reciprocal Rank Fusion (RRF) across modalities
 * (chats, code, browser pages, transcripts) and FTS5 query sanitization.
 *
 * One SQL statement per search: each modality's FTS5 table is ranked (BM25, `ORDER BY rank`), the top
 * per modality go into a single CTE that computes RRF (`weight / (k + rank)`) and returns the fused
 * top `limit` — so the database does the ranking and the JS side only fuses ranks.
 *
 * Performance target: <25 ms p95 at 250K chunks.
 */

import type { DatabaseSync } from "node:sqlite";

/** One hit from the retriever. */
export interface RetrieverHit {
  /** The modality (chats, code, browser, transcripts). */
  modality: string;
  /** The chunk id. */
  chunkId: string;
  /** The score (RRF-fused). */
  score: number;
  /** A snippet of the matched text. */
  snippet: string;
}

/** Options for the retriever. */
export interface RetrieverOptions {
  /** The RRF constant (default: 60). */
  rrfK?: number;
  /** Modality weights (default: equal weight for all four modalities). */
  modalityWeights?: Record<string, number>;
  /** How many rows each modality contributes to the fusion (default: 40, per the research). */
  perModality?: number;
}

/** The modalities searched by default, in order. */
export const DEFAULT_MODALITIES = ["chats", "code", "browser", "transcripts"] as const;

/** Default modality weights (equal weight). */
const DEFAULT_WEIGHTS: Record<string, number> = {
  chats: 1.0,
  code: 1.0,
  browser: 1.0,
  transcripts: 1.0,
};

/**
 * A snippet of a matched text: the text itself, capped (FTS5's snippet() cannot run inside a CTE,
 * so the search returns the text and the snippet is cut here).
 *
 * @param text - The matched chunk text.
 * @param maxLength - The maximum snippet length (default: 200).
 * @returns The snippet.
 */
export function makeSnippet(text: string, maxLength: number = 200): string {
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength - 1) + "…";
}

/**
 * Sanitizes a query for FTS5: each word becomes a quoted string literal, so no user text can be read
 * as an FTS5 operator or syntax (`"`, `*`, `(`, `)`, `-`, `^`, column filters, `NEAR`, …). The FTS5
 * keywords AND/OR/NOT are quoted too — as literals they are searched as words, never parsed.
 *
 * @param query - The raw user query.
 * @returns A safe FTS5 query string (space-separated literals; empty when the query has no words).
 */
export function sanitizeFts5Query(query: string): string {
  if (!query || !query.trim()) return "";

  // One literal per word: wrap in double quotes, escaping internal quotes by doubling them.
  const words = query
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .map((word) => `"${word.replace(/"/g, '""')}"`);

  // Join with spaces: FTS5 reads consecutive bareword literals as implicit AND.
  return words.join(" ");
}

/**
 * Reciprocal Rank Fusion: fuses ranked lists from multiple sources.
 *
 * RRF score: sum over all lists of weight / (k + rank), where k is the RRF constant (typically 60).
 *
 * @param lists - An array of {hits: RetrieverHit[], weight: number} objects, one per modality.
 * @param k - The RRF constant (default: 60).
 * @returns Fused hits, sorted by score descending.
 */
export function reciprocalRankFusion(
  lists: Array<{ hits: RetrieverHit[]; weight: number }>,
  k: number = 60
): RetrieverHit[] {
  const fused = new Map<string, RetrieverHit>();

  for (const { hits, weight } of lists) {
    for (let i = 0; i < hits.length; i++) {
      const hit = hits[i]!;
      const rrfScore = weight / (k + i + 1);

      const key = `${hit.modality}:${hit.chunkId}`;
      const existing = fused.get(key);

      if (existing) {
        existing.score += rrfScore;
      } else {
        fused.set(key, {
          ...hit,
          score: rrfScore,
        });
      }
    }
  }

  // Sort by score descending.
  return Array.from(fused.values()).sort((a, b) => b.score - a.score);
}

/**
 * A hybrid retriever that searches across modalities and fuses results with RRF in a single query.
 */
export class HybridRetriever {
  private db: DatabaseSync;
  private opts: Required<Pick<RetrieverOptions, "rrfK" | "perModality">> & { modalityWeights: Record<string, number> };
  /** Which modalities have an FTS5 table in this database (checked once, then cached). */
  private present: Map<string, boolean> = new Map();
  /** The prepared statements, keyed by the database shape they were built for. */
  private stmt: { key: string; fused: ReturnType<DatabaseSync["prepare"]>; per: Map<string, ReturnType<DatabaseSync["prepare"]>> } | undefined;

  /**
   * Creates a hybrid retriever.
   *
   * @param db - The SQLite database.
   * @param options - Retriever options.
   */
  constructor(db: DatabaseSync, options: RetrieverOptions = {}) {
    this.db = db;
    this.opts = {
      rrfK: options.rrfK ?? 60,
      perModality: options.perModality ?? 40,
      modalityWeights: options.modalityWeights ?? DEFAULT_WEIGHTS,
    };
  }

  /**
   * Searches across all modalities and returns fused results.
   *
   * @param query - The search query.
   * @param limit - Maximum number of results to return (default: 20).
   * @returns Fused hits, sorted by score descending.
   */
  search(query: string, limit: number = 20): RetrieverHit[] {
    if (!query || !query.trim()) return [];

    const sanitized = sanitizeFts5Query(query);
    if (!sanitized) return [];

    const stmt = this.statements();
    if (!stmt) return [];

    // One statement: rank, fuse and slice inside SQLite.
    try {
      const rows = stmt.fused.all(sanitized, limit) as Array<{ modality: string; chunk_id: string; score: number; text: string }>;
      return rows.map((row) => ({ modality: row.modality, chunkId: row.chunk_id, score: row.score, snippet: makeSnippet(row.text) }));
    } catch {
      // The fused query failed (for example a table dropped mid-search): fuse per-modality lists in JS.
      const lists: Array<{ hits: RetrieverHit[]; weight: number }> = [];
      for (const [modality, s] of stmt.per) {
        let hits: RetrieverHit[] = [];
        try {
          const rows = s.all(sanitized, this.opts.perModality) as Array<{ chunk_id: string; text: string }>;
          hits = rows.map((row) => ({ modality, chunkId: row.chunk_id, score: 0, snippet: makeSnippet(row.text) }));
        } catch {
          hits = [];
        }
        lists.push({ hits, weight: this.opts.modalityWeights[modality] ?? 1.0 });
      }
      return reciprocalRankFusion(lists, this.opts.rrfK).slice(0, limit);
    }
  }

  /** The prepared statements for the current database shape (built on first search, then cached). */
  private statements(): { key: string; fused: ReturnType<DatabaseSync["prepare"]>; per: Map<string, ReturnType<DatabaseSync["prepare"]>> } | null {
    const key = Object.keys(this.opts.modalityWeights)
      .filter((m) => this.hasTable(m))
      .join(",");
    if (this.stmt && this.stmt.key === key) return this.stmt;

    const modalities = key ? key.split(",") : [];
    if (!modalities.length) {
      // Nothing to search yet: cache the empty shape so we do not re-check tables every search.
      try {
        this.stmt = { key, fused: this.db.prepare("SELECT 1 WHERE 0"), per: new Map() };
      } catch {
        // The database is closed or gone: report nothing.
      }
      return this.stmt ?? null;
    }

    // One statement: rank each modality by BM25, fuse with RRF in a CTE, return the fused top `limit`.
    // snippet() cannot run inside a CTE (FTS5 context), so the text rides along and the snippet is cut in JS.
    const parts = modalities.map(
      (m, i) => `ranked${i} AS (
         SELECT ? AS modality, chunk_id, text,
                row_number() OVER (ORDER BY rank ASC) AS rn
         FROM ${m}_fts WHERE ${m}_fts MATCH ?
         ORDER BY rank ASC LIMIT ?)`
    );
    const scored = modalities
      .map((m, i) => `SELECT ? AS modality, chunk_id, text, rn, (? / (? + rn)) AS s FROM ranked${i}`)
      .join(" UNION ALL ");
    const sql = `WITH ${parts.join(",\n ")},
       all_scores AS (${scored})
       SELECT modality, chunk_id, SUM(s) AS score, text
       FROM all_scores GROUP BY modality, chunk_id
       ORDER BY score DESC LIMIT ?`;

    try {
      const fused = this.db.prepare(sql);
      const per = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
      for (const m of modalities) {
        per.set(
          m,
          this.db.prepare(
            `SELECT chunk_id, text FROM ${m}_fts WHERE ${m}_fts MATCH ? ORDER BY rank ASC LIMIT ?`
          )
        );
      }
      this.stmt = { key, fused, per };
      return this.stmt;
    } catch {
      return null;
    }
  }

  /** Whether a modality's FTS5 table exists in this database (cached per modality). */
  private hasTable(modality: string): boolean {
    const known = this.present.get(modality);
    if (known !== undefined) return known;
    let ok = false;
    try {
      const row = this.db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name = ?").get(`${modality}_fts`);
      ok = !!row;
    } catch {
      ok = false;
    }
    this.present.set(modality, ok);
    return ok;
  }
}