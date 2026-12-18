//! SQLite telemetry store in WAL mode. Migrations are numbered and tracked in `PRAGMA user_version`, so opening an
//! older file upgrades it in one transaction per step and opening a current file changes nothing.

use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

/// Each entry moves the schema from version `i` to `i + 1`.
const MIGRATIONS: &[&str] = &[
    // 1: request log and handoff log, both keyed by W3C trace_id.
    "CREATE TABLE requests (
        id INTEGER PRIMARY KEY,
        trace_id TEXT NOT NULL,
        span_id TEXT NOT NULL,
        parent_span_id TEXT,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        status INTEGER NOT NULL,
        started_at_ms INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL
    );
    CREATE INDEX requests_trace ON requests(trace_id);
    CREATE TABLE handoffs (
        id INTEGER PRIMARY KEY,
        trace_id TEXT NOT NULL,
        span_id TEXT NOT NULL,
        parent_span_id TEXT,
        from_agent TEXT NOT NULL,
        to_agent TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX handoffs_trace ON handoffs(trace_id);",
    // 2: model calls made by the router or an agent inside a trace.
    "CREATE TABLE model_calls (
        id INTEGER PRIMARY KEY,
        trace_id TEXT NOT NULL,
        span_id TEXT NOT NULL,
        parent_span_id TEXT,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        tokens_in INTEGER NOT NULL DEFAULT 0,
        tokens_out INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        ok INTEGER NOT NULL DEFAULT 1,
        created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX model_calls_trace ON model_calls(trace_id);",
];

/// The schema version after all migrations.
pub const LATEST_VERSION: i64 = MIGRATIONS.len() as i64;

/// Opens (or creates) the store at `path`, switches it to WAL and runs pending migrations.
pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let mut conn = Connection::open(path)?;
    let mode: String = conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
    if !mode.eq_ignore_ascii_case("wal") {
        return Err(rusqlite::Error::InvalidQuery);
    }
    conn.execute_batch("PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")?;
    migrate(&mut conn)?;
    Ok(conn)
}

/// Runs every migration above the file's `user_version`, each in its own transaction.
pub fn migrate(conn: &mut Connection) -> rusqlite::Result<i64> {
    let mut version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    while (version as usize) < MIGRATIONS.len() {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATIONS[version as usize])?;
        version += 1;
        tx.execute_batch(&format!("PRAGMA user_version={version}"))?;
        tx.commit()?;
    }
    Ok(version)
}

/// One request row (a server span).
pub struct RequestRow<'a> {
    pub trace_id: &'a str,
    pub span_id: &'a str,
    pub parent_span_id: Option<&'a str>,
    pub method: &'a str,
    pub path: &'a str,
    pub status: u16,
    pub started_at_ms: i64,
    pub duration_ms: i64,
}

/// Logs one request.
pub fn log_request(conn: &Connection, r: &RequestRow) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO requests (trace_id, span_id, parent_span_id, method, path, status, started_at_ms, duration_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![r.trace_id, r.span_id, r.parent_span_id, r.method, r.path, r.status, r.started_at_ms, r.duration_ms],
    )?;
    Ok(())
}

/// Logs one handoff between agents (a child span of the request that made it).
#[allow(clippy::too_many_arguments)]
pub fn log_handoff(
    conn: &Connection,
    trace_id: &str,
    span_id: &str,
    parent_span_id: Option<&str>,
    from_agent: &str,
    to_agent: &str,
    summary: &str,
    created_at_ms: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO handoffs (trace_id, span_id, parent_span_id, from_agent, to_agent, summary, created_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![trace_id, span_id, parent_span_id, from_agent, to_agent, summary, created_at_ms],
    )?;
    Ok(())
}

/// Every request and handoff of one trace, oldest first, as JSON.
pub fn trace_json(conn: &Connection, trace_id: &str) -> rusqlite::Result<serde_json::Value> {
    let mut stmt = conn.prepare(
        "SELECT span_id, parent_span_id, method, path, status, started_at_ms, duration_ms
         FROM requests WHERE trace_id = ?1 ORDER BY id",
    )?;
    let requests = stmt
        .query_map([trace_id], |r| {
            Ok(serde_json::json!({
                "span_id": r.get::<_, String>(0)?,
                "parent_span_id": r.get::<_, Option<String>>(1)?,
                "method": r.get::<_, String>(2)?,
                "path": r.get::<_, String>(3)?,
                "status": r.get::<_, i64>(4)?,
                "started_at_ms": r.get::<_, i64>(5)?,
                "duration_ms": r.get::<_, i64>(6)?,
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut stmt = conn.prepare(
        "SELECT span_id, parent_span_id, from_agent, to_agent, summary, created_at_ms
         FROM handoffs WHERE trace_id = ?1 ORDER BY id",
    )?;
    let handoffs = stmt
        .query_map([trace_id], |r| {
            Ok(serde_json::json!({
                "span_id": r.get::<_, String>(0)?,
                "parent_span_id": r.get::<_, Option<String>>(1)?,
                "from": r.get::<_, String>(2)?,
                "to": r.get::<_, String>(3)?,
                "summary": r.get::<_, String>(4)?,
                "created_at_ms": r.get::<_, i64>(5)?,
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(serde_json::json!({ "trace_id": trace_id, "requests": requests, "handoffs": handoffs }))
}

/// True when `table` exists in the store.
pub fn has_table(conn: &Connection, table: &str) -> rusqlite::Result<bool> {
    conn.query_row("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1", [table], |_| Ok(()))
        .optional()
        .map(|r| r.is_some())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A fresh file path under the temp folder (WAL needs a real file, not `:memory:`).
    pub(crate) fn temp_db(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kesher-lead-daemon-{tag}-{}-{}", std::process::id(), crate::trace::random_hex(4)));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("telemetry.db")
    }

    #[test]
    fn fresh_store_is_wal_with_all_tables() {
        let path = temp_db("fresh");
        let conn = open(&path).unwrap();
        let mode: String = conn.query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap();
        assert_eq!(mode.to_lowercase(), "wal");
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, LATEST_VERSION);
        for t in ["requests", "handoffs", "model_calls"] {
            assert!(has_table(&conn, t).unwrap(), "missing {t}");
        }
        drop(conn);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn reopening_is_a_no_op_and_old_files_upgrade() {
        let path = temp_db("upgrade");
        {
            // A version-1 file made by an older build.
            let mut conn = Connection::open(&path).unwrap();
            let tx = conn.transaction().unwrap();
            tx.execute_batch(MIGRATIONS[0]).unwrap();
            tx.execute_batch("PRAGMA user_version=1").unwrap();
            tx.commit().unwrap();
            log_handoff(&conn, "t1", "s1", None, "lead", "coder", "kept", 1).unwrap();
        }
        let mut conn = open(&path).unwrap();
        assert!(has_table(&conn, "model_calls").unwrap());
        assert_eq!(migrate(&mut conn).unwrap(), LATEST_VERSION);
        let kept: i64 = conn.query_row("SELECT COUNT(*) FROM handoffs", [], |r| r.get(0)).unwrap();
        assert_eq!(kept, 1);
        drop(conn);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn trace_rows_come_back_by_trace_id() {
        let path = temp_db("trace");
        let conn = open(&path).unwrap();
        let tid = "a".repeat(32);
        let row = RequestRow {
            trace_id: &tid,
            span_id: "b1",
            parent_span_id: None,
            method: "POST",
            path: "/v1/handoff",
            status: 200,
            started_at_ms: 1,
            duration_ms: 2,
        };
        log_request(&conn, &row).unwrap();
        log_handoff(&conn, row.trace_id, "c1", Some("b1"), "lead", "coder", "fix login", 3).unwrap();
        log_handoff(&conn, "other", "d1", None, "lead", "coder", "not mine", 4).unwrap();
        let j = trace_json(&conn, row.trace_id).unwrap();
        assert_eq!(j["requests"].as_array().unwrap().len(), 1);
        assert_eq!(j["handoffs"].as_array().unwrap().len(), 1);
        assert_eq!(j["handoffs"][0]["parent_span_id"], "b1");
        drop(conn);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
