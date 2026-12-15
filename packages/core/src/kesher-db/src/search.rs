use std::collections::HashMap;

use crate::{Database, Error, Kind, Result};

#[derive(Debug, Default)]
pub struct SearchQuery<'a> {
    pub text: &'a str,
    pub embedding: Option<&'a [f32]>,
    /// Number of hits to return, from 0 to 100.
    pub limit: usize,
}

#[derive(Debug, PartialEq)]
pub struct SearchHit {
    pub kind: Kind,
    pub document_id: String,
    pub position: usize,
    pub title: String,
    pub body: String,
    pub score: f64,
    /// One-based rank in the FTS5 candidate set.
    pub lexical_rank: Option<usize>,
    /// One-based rank in the sqlite-vec candidate set.
    pub semantic_rank: Option<usize>,
}

#[derive(Default)]
struct Candidates {
    ids: Vec<i64>,
    confidence: f64,
}

#[derive(Default)]
struct Fused {
    score: f64,
    lexical_rank: Option<usize>,
    semantic_rank: Option<usize>,
}

impl Database {
    /// Searches FTS5 BM25 and sqlite-vec cosine neighbors and fuses their ranks.
    /// Blank text or an absent embedding permits single-index search.
    pub fn search(&self, query: SearchQuery<'_>) -> Result<Vec<SearchHit>> {
        if query.limit > 100 {
            return Err(Error::Invalid("search limit exceeds 100"));
        }
        let embedding = query
            .embedding
            .map(|values| self.embedding_bytes(values))
            .transpose()?;
        if query.limit == 0 {
            return Ok(Vec::new());
        }
        let text = match_query(query.text);
        let candidate_limit = (query.limit * 4).max(32) as i64;
        self.connection.transaction("BEGIN", || {
            let lexical = self.lexical_candidates(&text, candidate_limit)?;
            let semantic = self.semantic_candidates(embedding.as_deref(), candidate_limit)?;
            let ranked = fuse(lexical, semantic, query.limit);
            let chunk = self.connection.prepare(
                "SELECT chunks.kind, chunks.document_id, chunks.position, documents.title, chunks.body
                 FROM chunks JOIN documents
                   ON documents.kind = chunks.kind AND documents.id = chunks.document_id
                 WHERE chunks.id = ?1",
            )?;
            let mut hits = Vec::with_capacity(ranked.len());
            for (id, fused) in ranked {
                chunk.integer(1, id)?;
                if !chunk.step()? {
                    return Err(Error::Invalid("search index references a missing chunk"));
                }
                hits.push(SearchHit {
                    kind: Kind::from_sql(chunk.int(0))?,
                    document_id: chunk.string(1)?,
                    position: chunk.int(2) as usize,
                    title: chunk.string(3)?,
                    body: chunk.string(4)?,
                    score: fused.score,
                    lexical_rank: fused.lexical_rank,
                    semantic_rank: fused.semantic_rank,
                });
                chunk.reset()?;
            }
            Ok(hits)
        })
    }

    fn lexical_candidates(&self, text: &str, limit: i64) -> Result<Candidates> {
        let mut candidates = Candidates::default();
        if text.is_empty() {
            return Ok(candidates);
        }
        let rows = self.connection.prepare(
            "SELECT rowid, rank FROM chunks_fts WHERE chunks_fts MATCH ?1 ORDER BY rank LIMIT ?2",
        )?;
        rows.text(1, text)?;
        rows.integer(2, limit)?;
        if rows.step()? {
            // FTS5 negates BM25. Saturate large scores so a rare term cannot suppress vector hits.
            let strength = (-rows.real(1)).max(0.0);
            candidates.confidence = strength / (strength + 2.0);
            candidates.ids.push(rows.int(0));
            while rows.step()? {
                candidates.ids.push(rows.int(0));
            }
        }
        Ok(candidates)
    }

    fn semantic_candidates(&self, embedding: Option<&[u8]>, limit: i64) -> Result<Candidates> {
        let mut candidates = Candidates::default();
        let Some(embedding) = embedding else {
            return Ok(candidates);
        };
        let rows = self.connection.prepare(
            "SELECT rowid, distance FROM chunks_vec WHERE embedding MATCH ?1 AND k = ?2
             ORDER BY distance",
        )?;
        rows.blob(1, embedding)?;
        rows.integer(2, limit)?;
        if rows.step()? {
            candidates.confidence = (1.0 - rows.real(1)).clamp(0.0, 1.0);
            candidates.ids.push(rows.int(0));
            while rows.step()? {
                candidates.ids.push(rows.int(0));
            }
        }
        Ok(candidates)
    }
}

fn match_query(text: &str) -> String {
    text.split(|c: char| c.is_whitespace() || c == '\0')
        .filter(|term| term.chars().any(char::is_alphanumeric))
        .take(32)
        .map(|term| format!("\"{}\"", term.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" OR ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_literal_terms_including_hebrew() {
        assert_eq!(
            match_query("at:\"work\" \0 OR שלום"),
            "\"at:\"\"work\"\"\" OR \"OR\" OR \"שלום\""
        );
        assert_eq!(match_query(" - * \"\" "), "");
    }

    #[test]
    fn fusion_rewards_agreement_and_adapts_to_confidence() {
        let candidates = |ids: &[i64], confidence| Candidates { ids: ids.to_vec(), confidence };
        let ranked = fuse(candidates(&[1, 3], 0.0), candidates(&[2, 3], 1.0), 3);
        assert_eq!(ranked.iter().map(|(id, _)| *id).collect::<Vec<_>>(), [3, 2, 1]);
        assert_eq!(ranked[0].1.lexical_rank, Some(2));
        assert_eq!(ranked[0].1.semantic_rank, Some(2));
        let ranked = fuse(candidates(&[1, 3], 1.0), candidates(&[2, 3], 0.0), 2);
        assert_eq!(ranked.iter().map(|(id, _)| *id).collect::<Vec<_>>(), [3, 1]);
        let ranked = fuse(Candidates::default(), candidates(&[2], 0.0), 1);
        assert_eq!(ranked[0].1.score, 1.0 / 61.0);
    }
}

fn fuse(lexical: Candidates, semantic: Candidates, limit: usize) -> Vec<(i64, Fused)> {
    const RRF_K: f64 = 60.0;
    let lexical_weight = if lexical.ids.is_empty() {
        0.0
    } else if semantic.ids.is_empty() {
        1.0
    } else {
        // In hybrid mode each ranker retains at least a quarter of the weight.
        0.5 + 0.25 * (lexical.confidence - semantic.confidence)
    };
    let mut fused = HashMap::<i64, Fused>::with_capacity(lexical.ids.len() + semantic.ids.len());
    for (index, id) in lexical.ids.into_iter().enumerate() {
        let rank = index + 1;
        let entry = fused.entry(id).or_default();
        entry.score += lexical_weight / (RRF_K + rank as f64);
        entry.lexical_rank = Some(rank);
    }
    for (index, id) in semantic.ids.into_iter().enumerate() {
        let rank = index + 1;
        let entry = fused.entry(id).or_default();
        entry.score += (1.0 - lexical_weight) / (RRF_K + rank as f64);
        entry.semantic_rank = Some(rank);
    }
    let mut ranked: Vec<_> = fused.into_iter().collect();
    ranked.sort_unstable_by(|a, b| b.1.score.total_cmp(&a.1.score).then_with(|| a.0.cmp(&b.0)));
    ranked.truncate(limit);
    ranked
}
