//! kesherd's state: one SQLite file in WAL mode, with full-text search (FTS5) and vectors (HNSW).
//!
//! WAL lets readers (the phone, the web page) read while the daemon writes, and a crash loses at most the last
//! transaction. Notes are the text rows; `notes_fts` is an external-content FTS5 index kept in step by triggers;
//! `vectors` holds one f32 embedding per note (little-endian), which `Hnsw` indexes in memory.

use crate::hnsw::Hnsw;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

pub struct Store {
    conn: Connection,
    index: Option<Hnsw>,
    journal_mode: String,
}

/// One found note.
pub struct Hit {
    pub id: i64,
    pub kind: String,
    pub body: String,
    /// FTS5 bm25 rank (lower is better) or cosine distance (0 = same direction).
    pub score: f64,
}

fn e(err: rusqlite::Error) -> String {
    err.to_string()
}

fn to_blob(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|x| x.to_le_bytes()).collect()
}

fn from_blob(b: &[u8]) -> Vec<f32> {
    b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

/// Turns free text into an FTS5 query of quoted words, so a user's `"` or `AND` is never FTS syntax.
fn fts_query(q: &str) -> String {
    q.split_whitespace().map(|t| format!("\"{}\"", t.replace('"', "\"\""))).collect::<Vec<_>>().join(" ")
}

const SCHEMA: &str = "
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(body, content='notes', content_rowid='id', tokenize='unicode61');
CREATE TRIGGER IF NOT EXISTS notes_ai AFTER INSERT ON notes BEGIN
  INSERT INTO notes_fts(rowid, body) VALUES (new.id, new.body);
END;
CREATE TRIGGER IF NOT EXISTS notes_ad AFTER DELETE ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, body) VALUES ('delete', old.id, old.body);
END;
CREATE TABLE IF NOT EXISTS vectors (
  note_id INTEGER PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  dim INTEGER NOT NULL,
  data BLOB NOT NULL
);
";

impl Store {
    /// Opens (or creates) the state file, turns WAL on, and rebuilds the vector index from the `vectors` table.
    pub fn open(path: &Path) -> Result<Store, String> {
        let conn = Connection::open(path).map_err(e)?;
        // `PRAGMA journal_mode` answers with the mode it is now in, so it is read as a row.
        let journal_mode: String = conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get(0)).map_err(e)?;
        conn.execute_batch(SCHEMA).map_err(e)?;
        let mut store = Store { conn, index: None, journal_mode: journal_mode.to_lowercase() };
        store.rebuild_index()?;
        Ok(store)
    }

    fn rebuild_index(&mut self) -> Result<(), String> {
        let mut stmt = self.conn.prepare("SELECT note_id, data FROM vectors ORDER BY note_id").map_err(e)?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?))).map_err(e)?;
        let mut index: Option<Hnsw> = None;
        for row in rows {
            let (id, blob) = row.map_err(e)?;
            let v = from_blob(&blob);
            let h = index.get_or_insert_with(|| Hnsw::new(v.len()));
            // A row of another length (an old embedding model) is skipped, not fatal.
            let _ = h.insert(id, &v);
        }
        drop(stmt);
        self.index = index;
        Ok(())
    }

    /// "wal" when the file is in WAL mode ("memory" for an in-memory database).
    pub fn journal_mode(&self) -> &str {
        &self.journal_mode
    }

    /// Adds a note, and its vector when one is given; both in one transaction.
    pub fn add(&mut self, kind: &str, body: &str, vector: Option<&[f32]>) -> Result<i64, String> {
        if let (Some(v), Some(h)) = (vector, &self.index) {
            if v.len() != h.dim() {
                return Err(format!("vector has {} numbers, the store holds {}", v.len(), h.dim()));
            }
        }
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
        let tx = self.conn.transaction().map_err(e)?;
        tx.execute("INSERT INTO notes (kind, body, created_at) VALUES (?1, ?2, ?3)", params![kind, body, now]).map_err(e)?;
        let id = tx.last_insert_rowid();
        if let Some(v) = vector {
            tx.execute("INSERT INTO vectors (note_id, dim, data) VALUES (?1, ?2, ?3)", params![id, v.len() as i64, to_blob(v)]).map_err(e)?;
        }
        tx.commit().map_err(e)?;
        if let Some(v) = vector {
            self.index.get_or_insert_with(|| Hnsw::new(v.len())).insert(id, v)?;
        }
        Ok(id)
    }

    fn note(&self, id: i64) -> Result<Option<(String, String)>, String> {
        self.conn
            .query_row("SELECT kind, body FROM notes WHERE id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(e)
    }

    /// Full-text search (FTS5, bm25 order).
    pub fn search_text(&self, q: &str, limit: usize) -> Result<Vec<Hit>, String> {
        let q = fts_query(q);
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let mut stmt = self
            .conn
            .prepare(
                "SELECT n.id, n.kind, n.body, bm25(notes_fts) FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid \
                 WHERE notes_fts MATCH ?1 ORDER BY bm25(notes_fts) LIMIT ?2",
            )
            .map_err(e)?;
        let rows = stmt
            .query_map(params![q, limit as i64], |r| Ok(Hit { id: r.get(0)?, kind: r.get(1)?, body: r.get(2)?, score: r.get(3)? }))
            .map_err(e)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(e)
    }

    /// Nearest notes to a vector (HNSW, cosine).
    pub fn search_vector(&self, v: &[f32], k: usize) -> Result<Vec<Hit>, String> {
        let Some(h) = &self.index else { return Ok(Vec::new()) };
        let mut out = Vec::new();
        for (id, d) in h.search(v, k)? {
            if let Some((kind, body)) = self.note(id)? {
                out.push(Hit { id, kind, body, score: d as f64 });
            }
        }
        Ok(out)
    }

    /// (notes, indexed vectors).
    pub fn counts(&self) -> Result<(i64, usize), String> {
        let n: i64 = self.conn.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0)).map_err(e)?;
        Ok((n, self.index.as_ref().map(|h| h.len()).unwrap_or(0)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db(name: &str) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("kesherd-test-{}-{name}.db", std::process::id()));
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", p.display()));
        }
        p
    }

    #[test]
    fn opens_in_wal_and_finds_text_and_vectors_again_after_reopen() {
        let p = temp_db("reopen");
        {
            let mut s = Store::open(&p).unwrap();
            assert_eq!(s.journal_mode(), "wal");
            s.add("memory", "the build server runs on Tuesday", Some(&[1.0, 0.0, 0.0])).unwrap();
            s.add("memory", "שלום עולם", Some(&[0.0, 1.0, 0.0])).unwrap();
            assert!(s.add("memory", "wrong length", Some(&[1.0])).is_err());
        }
        let s = Store::open(&p).unwrap();
        assert_eq!(s.counts().unwrap(), (2, 2));
        let t = s.search_text("build \"server", 5).unwrap();
        assert_eq!(t.len(), 1);
        assert_eq!(t[0].body, "the build server runs on Tuesday");
        assert_eq!(s.search_text("עולם", 5).unwrap().len(), 1);
        let v = s.search_vector(&[0.1, 0.9, 0.0], 1).unwrap();
        assert_eq!(v[0].body, "שלום עולם");
    }
}
