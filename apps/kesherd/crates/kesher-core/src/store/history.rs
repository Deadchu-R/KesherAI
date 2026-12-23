//! The history in `history.db`, as `SqliteHistoryStore` of packages/core/src/history-db.ts reads and writes it: the same SQL, the
//! same page rules and the same passage around searched words. Library only (no endpoint). Change both sides together.
//!
//! An `Err` means "leave it to the TypeScript": no file, a file from before the change feed (the app gives its rows
//! numbers when it opens it), or a row that cannot be read.
//!
//! Where it differs: a passage never ends in half an emoji; each write takes its change number inside one transaction,
//! from the file, while the TypeScript counts in memory. So one of the two writes a given file, never both.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, params_from_iter, Connection, OpenFlags, OptionalExtension, Row, TransactionBehavior};

use crate::json::{Value, Wire};
use crate::store::api::{HistoryChange, HistoryChangesPage, HistoryChangesQuery, HistoryItem, HistoryKind, HistoryQuery, HistoryStore, HistorySummary};

const SNIPPET: usize = 160;

/// The TypeScript's `SCHEMA`, byte for byte (SQLite keeps the text of each statement).
const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS history (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  saved_at INTEGER NOT NULL,
  text TEXT NOT NULL,
  meta TEXT,
  PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS history_updated ON history (updated_at DESC);
CREATE INDEX IF NOT EXISTS history_kind_updated ON history (kind, updated_at DESC);
CREATE TABLE IF NOT EXISTS history_deleted (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS history_deleted_seq ON history_deleted (seq);";

const TOP_SEQ: &str = "SELECT max(s) AS s FROM (SELECT max(seq) AS s FROM history UNION ALL SELECT max(seq) FROM history_deleted)";

fn text_of(e: rusqlite::Error) -> String {
    format!("history.db: {e}")
}

/// JavaScript's `\s`, which `trim` uses too.
fn js_space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// `snippetOf`: the passage around the words, or the start. Positions count UTF-16 units, as JavaScript does.
pub fn snippet_of(text: &str, q: &str) -> String {
    let flat = text.split(js_space).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    let units: Vec<u16> = flat.encode_utf16().collect();
    let at = if q.is_empty() {
        None
    } else {
        let lower = flat.to_lowercase();
        lower.find(&q.to_lowercase()).map(|byte| lower[..byte].encode_utf16().count())
    };
    let start = at.map_or(0, |at| at.saturating_sub(50)).min(units.len());
    let end = (start + SNIPPET).min(units.len());
    let cut: String = char::decode_utf16(units[start..end].iter().copied()).filter_map(Result::ok).collect();
    if start > 0 {
        format!("…{cut}")
    } else {
        cut
    }
}

/// `parseMeta`: what is not JSON is left out.
fn meta_of(meta: Option<String>) -> Option<Value> {
    meta.filter(|m| !m.is_empty()).and_then(|m| Value::parse(&m))
}

fn kind_of(text: String) -> Result<HistoryKind, String> {
    HistoryKind::from_value(&Value::Str(text)).ok_or_else(|| "history.db: an unknown kind".to_string())
}

struct Stored {
    kind: String,
    id: String,
    title: String,
    updated_at: String,
    text: String,
    meta: Option<String>,
}

fn stored(r: &Row<'_>) -> rusqlite::Result<Stored> {
    Ok(Stored { kind: r.get(0)?, id: r.get(1)?, title: r.get(2)?, updated_at: r.get(3)?, text: r.get(4)?, meta: r.get(5)? })
}

/// The store over an open `history.db`.
#[derive(Debug)]
pub struct SqliteHistory {
    db: Connection,
}

impl SqliteHistory {
    /// Opens (or makes) a `history.db` for writing, as the TypeScript does when it starts: the tables, the `seq` column,
    /// and numbers for rows from before the change feed, in the order they changed.
    pub fn open(file: &Path) -> Result<Self, String> {
        let mut db = Connection::open(file).map_err(text_of)?;
        db.busy_timeout(Duration::from_secs(5)).map_err(text_of)?;
        // `:memory:` and some file systems keep their own journal mode.
        let _ = db.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()));
        let step = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(text_of)?;
        step.execute_batch(SCHEMA).map_err(text_of)?;
        let has_seq: bool = step.query_row("SELECT EXISTS (SELECT 1 FROM pragma_table_info('history') WHERE name = 'seq')", [], |r| r.get(0)).map_err(text_of)?;
        if !has_seq {
            step.execute_batch("ALTER TABLE history ADD COLUMN seq INTEGER").map_err(text_of)?;
        }
        step.execute_batch("CREATE INDEX IF NOT EXISTS history_seq ON history (seq)").map_err(text_of)?;
        let mut seq = top_seq(&step)?;
        {
            let mut legacy = step.prepare("SELECT kind, id FROM history WHERE seq IS NULL ORDER BY updated_at, kind, id").map_err(text_of)?;
            let keys = legacy.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(text_of)?.collect::<rusqlite::Result<Vec<_>>>().map_err(text_of)?;
            for (kind, id) in keys {
                seq += 1;
                step.execute("UPDATE history SET seq = ? WHERE kind = ? AND id = ?", params![seq, kind, id]).map_err(text_of)?;
            }
        }
        step.commit().map_err(text_of)?;
        Ok(SqliteHistory { db })
    }

    /// Opens a `history.db` for reading only.
    pub fn open_read(file: &Path) -> Result<Self, String> {
        let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(text_of)?;
        db.busy_timeout(Duration::from_secs(5)).map_err(text_of)?;
        // Fails too when the `seq` column is not there yet.
        let unnumbered: bool = db.query_row("SELECT EXISTS (SELECT 1 FROM history WHERE seq IS NULL)", [], |r| r.get(0)).map_err(text_of)?;
        if unnumbered {
            return Err("history.db: rows without change numbers".to_string());
        }
        Ok(SqliteHistory { db })
    }

}

/// The newest change number.
fn top_seq(db: &Connection) -> Result<i64, String> {
    db.query_row(TOP_SEQ, [], |r| r.get::<_, Option<i64>>(0)).map(Option::unwrap_or_default).map_err(text_of)
}

/// The head of a change before its text is read.
struct Head {
    seq: i64,
    kind: String,
    id: String,
    deleted: bool,
    size: i64,
}

impl HistoryStore for SqliteHistory {
    fn put(&mut self, item: HistoryItem) -> Result<(), String> {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
        // `item.meta ? … : null`
        let meta = item.meta.as_ref().filter(|m| !matches!(m, Value::Null | Value::Bool(false))).map(Value::write);
        let write = self.db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(text_of)?;
        let seq = top_seq(&write)? + 1;
        let kind = item.kind.as_str();
        write
            .execute(
                "INSERT OR REPLACE INTO history (kind, id, title, updated_at, saved_at, text, meta, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                params![kind, item.id, item.title, item.updated_at, now, item.text, meta, seq],
            )
            .map_err(text_of)?;
        write.execute("DELETE FROM history_deleted WHERE kind = ? AND id = ?", params![kind, item.id]).map_err(text_of)?;
        write.commit().map_err(text_of)
    }

    fn remove(&mut self, kind: HistoryKind, id: &str) -> Result<(), String> {
        let write = self.db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(text_of)?;
        // The number is read before the row goes: it may be the newest.
        let seq = top_seq(&write)? + 1;
        let gone = write.execute("DELETE FROM history WHERE kind = ? AND id = ?", [kind.as_str(), id]).map_err(text_of)?;
        // Only a row that was there leaves a tombstone.
        if gone > 0 {
            write.execute("INSERT OR REPLACE INTO history_deleted (kind, id, seq) VALUES (?, ?, ?)", params![kind.as_str(), id, seq]).map_err(text_of)?;
        }
        write.commit().map_err(text_of)
    }

    fn get(&self, kind: HistoryKind, id: &str) -> Result<Option<HistoryItem>, String> {
        let sql = "SELECT kind, id, title, updated_at, text, meta FROM history WHERE kind = ? AND id = ?";
        let row = self.db.query_row(sql, [kind.as_str(), id], stored).optional().map_err(text_of)?;
        row.map(|r| Ok(HistoryItem { kind: kind_of(r.kind)?, id: r.id, title: r.title, updated_at: r.updated_at, text: r.text, meta: meta_of(r.meta) })).transpose()
    }

    fn list(&self, query: &HistoryQuery) -> Result<Vec<HistorySummary>, String> {
        let mut wheres = Vec::new();
        let mut args: Vec<&str> = Vec::new();
        if let Some(kind) = query.kind {
            wheres.push("kind = ?");
            args.push(kind.as_str());
        }
        if let Some(before) = query.before.as_deref().filter(|b| !b.is_empty()) {
            wheres.push("updated_at < ?");
            args.push(before);
        }
        let q = query.q.as_deref().unwrap_or_default().trim_matches(js_space);
        let filter = if wheres.is_empty() { String::new() } else { format!("WHERE {}", wheres.join(" AND ")) };
        let limit = match query.limit {
            None | Some(0) => 50,
            Some(n) => n.min(200),
        };
        let mut rows = Vec::new();
        if q.is_empty() {
            let sql = format!("SELECT kind, id, title, updated_at, substr(text, 1, {}) AS text, meta FROM history {filter} ORDER BY updated_at DESC LIMIT {limit}", SNIPPET * 2);
            let mut statement = self.db.prepare(&sql).map_err(text_of)?;
            for row in statement.query_map(params_from_iter(args), stored).map_err(text_of)? {
                rows.push(row.map_err(text_of)?);
            }
        } else {
            let mut keys = self.db.prepare(&format!("SELECT kind, id FROM history {filter} ORDER BY updated_at DESC")).map_err(text_of)?;
            let like = format!("%{}%", q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
            let sql = "SELECT kind, id, title, updated_at, text, meta FROM history WHERE kind = ? AND id = ? AND (title LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\')";
            let mut matching = self.db.prepare(sql).map_err(text_of)?;
            let mut found = keys.query(params_from_iter(args)).map_err(text_of)?;
            while let Some(key) = found.next().map_err(text_of)? {
                let (kind, id): (String, String) = (key.get(0).map_err(text_of)?, key.get(1).map_err(text_of)?);
                if let Some(row) = matching.query_row(params![kind, id, like, like], stored).optional().map_err(text_of)? {
                    rows.push(row);
                    if rows.len() >= limit {
                        break;
                    }
                }
            }
        }
        rows.into_iter()
            .map(|r| Ok(HistorySummary { kind: kind_of(r.kind)?, id: r.id, title: r.title, updated_at: r.updated_at, snippet: snippet_of(&r.text, q), meta: meta_of(r.meta) }))
            .collect()
    }

    fn stamps(&self, kind: HistoryKind) -> Result<BTreeMap<String, String>, String> {
        let mut statement = self.db.prepare("SELECT id, updated_at FROM history WHERE kind = ?").map_err(text_of)?;
        let rows = statement.query_map([kind.as_str()], |r| Ok((r.get(0)?, r.get(1)?))).map_err(text_of)?;
        rows.collect::<rusqlite::Result<_>>().map_err(text_of)
    }

    fn changes(&self, query: &HistoryChangesQuery) -> Result<HistoryChangesPage, String> {
        let since = i64::try_from(query.since).unwrap_or(i64::MAX);
        let limit = match query.limit {
            None | Some(0) => 200,
            Some(n) => n.min(500),
        };
        let cap = match query.max_bytes {
            None | Some(0) => 1024 * 1024,
            Some(n) => n.clamp(64 * 1024, 4 * 1024 * 1024),
        } as i64;
        // One read transaction, so the page and `last` are of one moment.
        let _read = self.db.unchecked_transaction().map_err(text_of)?;
        let sql = "SELECT seq, kind, id, deleted, size FROM (
           SELECT seq, kind, id, 0 AS deleted, length(text) + length(title) + length(coalesce(meta, '')) AS size FROM history WHERE seq > ?
           UNION ALL SELECT seq, kind, id, 1 AS deleted, 0 AS size FROM history_deleted WHERE seq > ?
         ) ORDER BY seq LIMIT 501";
        let mut statement = self.db.prepare(sql).map_err(text_of)?;
        let heads = statement
            .query_map([since, since], |r| Ok(Head { seq: r.get(0)?, kind: r.get(1)?, id: r.get(2)?, deleted: r.get(3)?, size: r.get(4)? }))
            .map_err(text_of)?;
        let (mut changes, mut picked, mut bytes, mut more, mut next) = (Vec::new(), 0, 0i64, false, since);
        for head in heads {
            let h = head.map_err(text_of)?;
            if picked >= limit || (picked > 0 && bytes + h.size > cap) {
                more = true;
                break;
            }
            picked += 1;
            bytes += h.size + 64;
            next = h.seq;
            let kind = kind_of(h.kind)?;
            let change = |deleted, item| HistoryChange { seq: h.seq as f64, kind, id: h.id.clone(), deleted, item };
            if h.deleted {
                changes.push(change(Some(true), None));
            } else if let Some(item) = self.get(kind, &h.id)? {
                changes.push(change(None, Some(item)));
            }
        }
        Ok(HistoryChangesPage { changes, next: next as f64, more, last: top_seq(&self.db)? as f64 })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passages() {
        assert_eq!(snippet_of(" a\n\n b\u{a0}c ", ""), "a b c");
        let long = format!("{}Needle tail", "x ".repeat(60));
        assert_eq!(snippet_of(&long, "needle"), format!("…{}Needle tail", "x ".repeat(25)));
        assert_eq!(snippet_of(&format!("{}😀", "a".repeat(159)), ""), "a".repeat(159), "no half emoji");
    }

    #[test]
    fn a_missing_file_is_left_to_the_app() {
        assert!(SqliteHistory::open_read(Path::new("/nonexistent/history.db")).is_err());
    }
}
