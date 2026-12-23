//! The history in `history.db`, as `SqliteHistoryStore` of packages/core/src/history-db.ts reads it: the same SQL, the
//! same page rules and the same passage around searched words. Library only (no endpoint). Change both sides together.
//!
//! An `Err` means "leave it to the TypeScript": no file, a file from before the change feed (the app gives its rows
//! numbers when it opens it), or a row that cannot be read.
//!
//! Where it differs: a passage never ends in half an emoji.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use rusqlite::{params, params_from_iter, Connection, OpenFlags, OptionalExtension, Row};

use crate::json::{Value, Wire};
use crate::store::api::{HistoryChange, HistoryChangesPage, HistoryChangesQuery, HistoryItem, HistoryKind, HistoryQuery, HistoryStore, HistorySummary};

const SNIPPET: usize = 160;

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

    /// The newest change number.
    fn last(&self) -> Result<i64, String> {
        let sql = "SELECT max(s) AS s FROM (SELECT max(seq) AS s FROM history UNION ALL SELECT max(seq) FROM history_deleted)";
        self.db.query_row(sql, [], |r| r.get::<_, Option<i64>>(0)).map(Option::unwrap_or_default).map_err(text_of)
    }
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
    fn put(&mut self, _item: HistoryItem) -> Result<(), String> {
        Err("history.db: open for reading only".to_string())
    }

    fn remove(&mut self, _kind: HistoryKind, _id: &str) -> Result<(), String> {
        Err("history.db: open for reading only".to_string())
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
        Ok(HistoryChangesPage { changes, next: next as f64, more, last: self.last()? as f64 })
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
