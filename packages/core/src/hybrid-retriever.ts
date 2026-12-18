/**
 * Hybrid search: a single-query SQLite retriever with Reciprocal Rank Fusion (RRF) across modalities
 * (chats, code, browser pages, transcripts) and FTS5 query sanitization.
 *
 * Performance target: <25 ms p95 at 250K chunks.
 */

import type { DatabaseSync } from "node:sqlite";

/** One hit from the retriever. */
export interface RetrieverHit {
  /** The modality (chats, code, browser pages, transcripts). */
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
  /** Modality weights (default: equal weight for all). */
  modalityWeights?: Record<string, number>;
}

/** Default modality weights (equal weight). */
const DEFAULT_WEIGHTS: Record<string, number> = {
  chats: 1.0,
  code: 1.0,
  browser: 1.0,
  transcripts: 1.0,
};

/**
 * Sanitizes a query for FTS5: escapes special characters and wraps words in quotes if needed.
 *
 * FTS5 special characters: `"`, `*`, `(`, `)`, `:`, `-`, `+`, `{`, `}`, `[`, `]`, `^`, `~`.
 *
 * @param query - The raw user query.
 * @returns A safe FTS5 query string.
 */
export function sanitizeFts5Query(query: string): string {
  if (!query || !query.trim()) return "";
  
  // Split into words, filter out FTS5 operators, and escape special chars
  const words = query
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .map((word) => {
      // If the word contains only safe characters (letters, numbers, Hebrew), keep it
      if (/^[a-zA-Z0-9\u0590-\u05ff]+$/.test(word)) {
        return word;
      }
      // Otherwise, wrap in quotes and escape internal quotes
      // FTS5 uses double-quotes for string literals, escape by doubling them
      return `"${word.replace(/"/g, '""')}"`;
    });
  
  // Join with spaces (implicit AND in FTS5)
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
  
  // Sort by score descending
  return Array.from(fused.values()).sort((a, b) => b.score - a.score);
}

/**
 * A hybrid retriever that searches across modalities and fuses results with RRF.
 */
export class HybridRetriever {
  private db: DatabaseSync;
  private opts: Required<RetrieverOptions>;
  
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
    
    // Search each modality
    const lists: Array<{ hits: RetrieverHit[]; weight: number }> = [];
    
    for (const [modality, weight] of Object.entries(this.opts.modalityWeights)) {
      const hits = this.searchModality(sanitized, modality);
      lists.push({ hits, weight });
    }
    
    // Fuse with RRF
    const fused = reciprocalRankFusion(lists, this.opts.rrfK);
    
    // Return top `limit`
    return fused.slice(0, limit);
  }
  
  /**
   * Searches one modality.
   *
   * @param sanitizedQuery - The sanitized FTS5 query.
   * @param modality - The modality to search.
   * @returns Hits from this modality, sorted by relevance.
   */
  private searchModality(sanitizedQuery: string, modality: string): RetrieverHit[] {
    // For now, return a placeholder. In a real implementation, this would:
    // 1. Query the modality's FTS5 table
    // 2. Return the top hits
    //
    // The table structure would be: CREATE TABLE {modality}_fts USING fts5(text, chunk_id, source_id)
    
    try {
      // Try to query the FTS5 table for this modality
      const stmt = this.db.prepare(
        `SELECT chunk_id, snippet({modality}_fts, 0, '[', ']', '...', 32) as snippet
         FROM {modality}_fts
         WHERE {modality}_fts MATCH ?
         ORDER BY rank
         LIMIT 50`
          .replace(/{modality}_fts/g, `${modality}_fts`)
      );
      
      const rows = stmt.all(sanitizedQuery) as Array<{ chunk_id: string; snippet: string }>;
      
      return rows.map((row) => ({
        modality,
        chunkId: row.chunk_id,
        score: 0, // RRF will compute the final score
        snippet: row.snippet,
      }));
    } catch (error) {
      // If the table doesn't exist or query fails, return empty
      console.error(`Failed to search modality ${modality}:`, error);
      return [];
    }
  }
}