//! The history store answers as the TypeScript's SQLite store does: replays `fixtures/history.jsonl`, which
//! tools/identity/fixtures/history.ts writes.

mod golden;

use std::path::PathBuf;

use kesher_core::json::{Value, Wire};
use kesher_core::store::api::*;
use kesher_core::store::history::SqliteHistory;
use rusqlite::{params_from_iter, Connection};

/// A file in a new temporary folder, removed with it.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("kesher-history-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The fixture writes the long text as `<big>`.
fn big() -> String {
    "b".repeat(70_000)
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn number(v: &Value, key: &str) -> Option<usize> {
    v.get(key).and_then(Value::as_f64).map(|n| n as usize)
}

fn written<T: Wire>(value: &T) -> String {
    value.to_value().write()
}

/// Compares every read of the fixture.
fn reads(store: &SqliteHistory) {
    let mut seen = 0;
    for (line, case) in golden::cases("history") {
        let Some(op) = text(&case, "op") else { continue };
        let kind = case.get("kind").and_then(HistoryKind::from_value);
        let out = case.get("out").map(Value::write).unwrap_or_default();
        let got = match op.as_str() {
            "get" => written(&store.get(kind.unwrap(), &text(&case, "id").unwrap()).unwrap().unwrap()),
            "list" => {
                let q = case.get("query").unwrap();
                let query = HistoryQuery { kind: q.get("kind").and_then(HistoryKind::from_value), q: text(q, "q"), before: text(q, "before"), limit: number(q, "limit") };
                written(&store.list(&query).unwrap())
            }
            "changes" => {
                let q = case.get("query").unwrap();
                let query = HistoryChangesQuery { since: number(q, "since").unwrap_or(0) as u64, limit: number(q, "limit"), max_bytes: number(q, "maxBytes") };
                written(&store.changes(&query).unwrap())
            }
            "stamps" => Value::Obj(store.stamps(kind.unwrap()).unwrap().into_iter().map(|(k, v)| (k, Value::Str(v))).collect()).write(),
            _ => continue,
        };
        assert_eq!(got.replace(&big(), "<big>"), out, "{line}");
        seen += 1;
    }
    assert!(seen > 20);
}

fn sql(v: &Value) -> rusqlite::types::Value {
    use rusqlite::types::Value as Sql;
    match v {
        Value::Str(s) => Sql::Text(s.replace("<big>", &big())),
        Value::Num(n) => Sql::Integer(n.parse().unwrap()),
        _ => Sql::Null,
    }
}

#[test]
fn reads_a_file_the_app_wrote() {
    let scratch = Scratch::new("read");
    let file = scratch.0.join("history.db");
    let db = Connection::open(&file).unwrap();
    db.execute_batch(
        "PRAGMA journal_mode = WAL;
         CREATE TABLE history (kind TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, updated_at TEXT NOT NULL, saved_at INTEGER NOT NULL,
           text TEXT NOT NULL, meta TEXT, seq INTEGER, PRIMARY KEY (kind, id));
         CREATE TABLE history_deleted (kind TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (kind, id));",
    )
    .unwrap();
    for (_, case) in golden::cases("history") {
        for (key, insert) in [("row", "INSERT INTO history VALUES (?,?,?,?,?,?,?,?)"), ("dead", "INSERT INTO history_deleted VALUES (?,?,?)")] {
            if let Some(Value::Arr(values)) = case.get(key) {
                db.execute(insert, params_from_iter(values.iter().map(sql))).unwrap();
            }
        }
    }
    reads(&SqliteHistory::open_read(&file).unwrap());
    db.execute("UPDATE history SET seq = NULL WHERE id = 'c-2'", []).unwrap();
    assert!(SqliteHistory::open_read(&file).is_err(), "rows from before the change feed");
}
