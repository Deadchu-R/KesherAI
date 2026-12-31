//! Spec/change metadata and its SQLite and JSON storage policies.

/// Durable task states in display order.
pub const KESHER_TASK_STATES: [&str; 8] = [
    "draft",
    "queued",
    "running",
    "input_required",
    "checks",
    "done",
    "failed",
    "cancelled",
];

use kesher_base::json::Value;
use rusqlite::types::{Value as SqlValue, ValueRef};
use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

type StoreResult<T> = Result<T, String>;

/// File, runtime and clock operations used by the store. File names passed to
/// this trait are fixed children of the supplied data directory.
pub trait SpecStoreHost {
    fn exists(&self, path: &Path) -> bool;
    fn sqlite_available(&self) -> bool;
    fn open_sqlite(&self, path: &Path) -> StoreResult<Box<dyn SpecDatabase>>;
    fn read_utf8(&self, path: &Path) -> io::Result<String>;
    fn write_utf8(&self, path: &Path, text: &str, mode: u32) -> io::Result<()>;
    fn rename(&self, from: &Path, to: &Path) -> io::Result<()>;
    fn wait(&self, duration: Duration);
    fn now_ms(&self) -> i64;
    fn process_id(&self) -> u32;
}

/// SQLite operations used by the store. Rows have their original column names.
pub trait SpecDatabase {
    fn exec(&self, sql: &str) -> StoreResult<()>;
    fn run(&self, sql: &str, args: &[Value]) -> StoreResult<u64>;
    fn all(&self, sql: &str, args: &[Value]) -> StoreResult<Vec<Value>>;
    fn close(self: Box<Self>) -> StoreResult<()>;
}

impl SpecDatabase for rusqlite::Connection {
    fn exec(&self, sql: &str) -> StoreResult<()> {
        self.execute_batch(sql).map_err(|err| err.to_string())
    }

    fn run(&self, sql: &str, args: &[Value]) -> StoreResult<u64> {
        let params = sql_params(args)?;
        self.execute(sql, rusqlite::params_from_iter(params))
            .map(|changes| changes as u64)
            .map_err(|err| err.to_string())
    }

    fn all(&self, sql: &str, args: &[Value]) -> StoreResult<Vec<Value>> {
        let params = sql_params(args)?;
        let mut stmt = self.prepare(sql).map_err(|err| err.to_string())?;
        let columns: Vec<_> = stmt.column_names().map(str::to_owned).collect();
        let rows = stmt.query_map(rusqlite::params_from_iter(params), |row| {
            let mut fields = Vec::with_capacity(columns.len());
            for (index, name) in columns.iter().enumerate() {
                let value = match row.get_ref(index)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(n) => Value::Num(n.to_string()),
                    ValueRef::Real(n) => Value::number(n),
                    ValueRef::Text(s) => Value::text(String::from_utf8_lossy(s)),
                    ValueRef::Blob(b) => Value::Arr(b.iter().map(|n| Value::Num(n.to_string())).collect()),
                };
                fields.push((name.clone(), value));
            }
            Ok(Value::Obj(fields))
        }).map_err(|err| err.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|err| err.to_string())
    }

    fn close(self: Box<Self>) -> StoreResult<()> {
        (*self).close().map_err(|(_, err)| err.to_string())
    }
}

fn sql_params(args: &[Value]) -> StoreResult<Vec<SqlValue>> {
    args.iter().enumerate().map(|(index, value)| match value {
        Value::Null => Ok(SqlValue::Null),
        Value::Bool(value) => Ok(SqlValue::Integer(i64::from(*value))),
        Value::Str(text) => Ok(SqlValue::Text(text.clone())),
        Value::Num(_) => Ok(SqlValue::Real(value.as_f64().unwrap_or(f64::NAN))),
        _ => Err(format!("Provided value cannot be bound to SQLite parameter {}.", index + 1)),
    }).collect()
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS kesher_records (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('spec','change')),
  title TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('draft','queued','running','input_required','checks','done','failed','cancelled')),
  task_id TEXT,
  meta TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS kesher_records_kind ON kesher_records (kind, state);
CREATE INDEX IF NOT EXISTS kesher_records_task ON kesher_records (task_id);

CREATE TABLE IF NOT EXISTS kesher_edges (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id, kind),
  FOREIGN KEY (from_id) REFERENCES kesher_records(id) ON DELETE CASCADE,
  FOREIGN KEY (to_id) REFERENCES kesher_records(id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS kesher_input_tokens (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  requester TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS kesher_input_tokens_task ON kesher_input_tokens (task_id, resolved_at);
"#;

enum Storage {
    Sqlite(Box<dyn SpecDatabase>),
    Json { file: std::path::PathBuf, data: Value },
}

/// An open spec store. Mutable access serializes writes, including retries.
pub struct KesherSpecStore<'a> {
    host: &'a dyn SpecStoreHost,
    storage: Storage,
}

/// Record fields and, when supplied by a non-JSON caller, a failed metadata serialization.
pub enum RecordInput<'a> {
    Json(&'a Value),
    UnserializableMeta(&'a Value),
}

impl<'a> From<&'a Value> for RecordInput<'a> {
    fn from(value: &'a Value) -> Self {
        Self::Json(value)
    }
}

/// Open SQLite when available, while keeping an existing JSON-only store on JSON.
pub fn open_kesher_spec_store<'a>(
    data_root: &Path,
    host: &'a dyn SpecStoreHost,
) -> StoreResult<KesherSpecStore<'a>> {
    let db_file = data_root.join("kesher-specs.db");
    let file = data_root.join("kesher-specs.json");
    let storage = if (host.exists(&db_file) || !host.exists(&file)) && host.sqlite_available() {
        let db = host.open_sqlite(&db_file)?;
        db.exec("PRAGMA journal_mode = WAL;")?;
        db.exec("PRAGMA foreign_keys = ON;")?;
        db.exec(SCHEMA)?;
        Storage::Sqlite(db)
    } else {
        let mut data = object([
            ("records", Value::Arr(Vec::new())),
            ("edges", Value::Arr(Vec::new())),
            ("tokens", Value::Arr(Vec::new())),
        ]);
        match host.read_utf8(&file) {
            Ok(text) => {
                let loaded = Value::parse(&text).ok_or_else(|| invalid_json(&text))?;
                for (key, value) in spread(javascript_value(&loaded)) {
                    set(&mut data, &key, value);
                }
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(err.to_string()),
        }
        Storage::Json { file, data }
    };
    Ok(KesherSpecStore { host, storage })
}

impl KesherSpecStore<'_> {
    /// Name of the selected storage backend.
    pub fn kind(&self) -> &'static str {
        match self.storage {
            Storage::Sqlite(_) => "sqlite",
            Storage::Json { .. } => "json",
        }
    }

    /// Validate the record fields in the source's error order.
    pub fn preflight<'a>(&self, input: impl Into<RecordInput<'a>>) -> StoreResult<Value> {
        let (_, errors) = validate(input.into())?;
        Ok(object([
            ("ok", Value::Bool(errors.is_empty())),
            ("errors", Value::Arr(errors.into_iter().map(Value::text).collect())),
        ]))
    }

    /// Insert or replace a record, preserving its original creation time.
    pub fn upsert<'a>(&mut self, input: impl Into<RecordInput<'a>>) -> StoreResult<()> {
        let (input, errors) = validate(input.into())?;
        if !errors.is_empty() {
            return Err(format!("preflight failed: {}", errors.join("; ")));
        }
        let now = now(self.host);
        let id = field(input, "id");
        let meta = input.get("meta").map(|value| Value::text(stringify(value)));
        match &mut self.storage {
            Storage::Sqlite(db) => {
                db.exec("BEGIN")?;
                let write = || {
                    let row = db.all(
                        "SELECT created_at FROM kesher_records WHERE id = ?",
                        std::slice::from_ref(&id),
                    )?;
                    let created = row.first().map_or_else(|| now.clone(), |r| number(r.get("created_at")));
                    db.run(
                        concat!(
                            "INSERT INTO kesher_records (id, kind, title, state, task_id, meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ",
                            "ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, title=excluded.title, state=excluded.state, task_id=excluded.task_id, meta=excluded.meta, updated_at=excluded.updated_at"
                        ),
                        &[id.clone(), field(input, "kind"), field(input, "title"), field(input, "state"),
                          field(input, "taskId"), meta.unwrap_or(Value::Null), created, now],
                    )?;
                    db.exec("COMMIT")
                };
                if let Err(err) = write() {
                    db.exec("ROLLBACK")?;
                    return Err(err);
                }
            }
            Storage::Json { data, .. } => {
                let records = collection_mut(data, "records", "findIndex")?;
                let index = records.iter().position(|r| r.get("id") == Some(&id));
                let created = index.and_then(|i| non_null(records[i].get("createdAt"))).cloned().unwrap_or_else(|| now.clone());
                let mut record = object([
                    ("id", id), ("kind", field(input, "kind")), ("title", field(input, "title")),
                    ("state", field(input, "state")), ("createdAt", created), ("updatedAt", now),
                ]);
                if let Some(task) = input.get("taskId") {
                    set(&mut record, "taskId", task.clone());
                }
                if let Some(meta) = meta {
                    set(&mut record, "meta", meta);
                }
                if let Some(i) = index {
                    records[i] = record;
                } else {
                    records.push(record);
                }
                self.save()?;
            }
        }
        Ok(())
    }

    /// Find a record by id.
    pub fn get(&self, id: &Value) -> StoreResult<Option<Value>> {
        match &self.storage {
            Storage::Sqlite(db) => Ok(db.all("SELECT * FROM kesher_records WHERE id = ?", std::slice::from_ref(id))?
                .first().map(row_to_record)),
            Storage::Json { data, .. } => Ok(collection(data, "records", "find")?
                .iter().find(|row| row.get("id") == Some(id)).cloned()),
        }
    }

    /// List records by descending update time, then by id.
    pub fn list(&self, kind: Option<&Value>) -> StoreResult<Vec<Value>> {
        let kind = kind.filter(|kind| truthy(kind));
        match &self.storage {
            Storage::Sqlite(db) => {
                let rows = match kind {
                    Some(kind) => db.all("SELECT * FROM kesher_records WHERE kind = ? ORDER BY updated_at DESC, id", std::slice::from_ref(kind)),
                    None => db.all("SELECT * FROM kesher_records ORDER BY updated_at DESC, id", &[]),
                }?;
                Ok(rows.iter().map(row_to_record).collect())
            }
            Storage::Json { data, .. } => {
                let mut rows: Vec<_> = collection(data, "records", "filter")?.iter()
                    .filter(|row| kind.is_none_or(|kind| row.get("kind") == Some(kind))).cloned().collect();
                rows.sort_by(|a, b| numeric_cmp(b.get("updatedAt"), a.get("updatedAt"))
                    .then_with(|| js_string(a.get("id")).encode_utf16().cmp(js_string(b.get("id")).encode_utf16())));
                Ok(rows)
            }
        }
    }

    /// Update a record's state and timestamp.
    pub fn set_state(&mut self, id: &Value, state: &Value) -> StoreResult<()> {
        if !valid_state(Some(state)) {
            return Err(format!("invalid state: {}", js_string(Some(state))));
        }
        match &mut self.storage {
            Storage::Sqlite(db) => {
                let changes = db.run("UPDATE kesher_records SET state = ?, updated_at = ? WHERE id = ?",
                    &[state.clone(), now(self.host), id.clone()])?;
                if changes == 0 {
                    return Err(not_found(id));
                }
            }
            Storage::Json { data, .. } => {
                let row = collection_mut(data, "records", "find")?.iter_mut()
                    .find(|row| row.get("id") == Some(id)).ok_or_else(|| not_found(id))?;
                set(row, "state", state.clone());
                set(row, "updatedAt", now(self.host));
                self.save()?;
            }
        }
        Ok(())
    }

    /// Add a dependency edge, leaving an existing identical edge untouched.
    pub fn add_edge(&mut self, edge: &Value) -> StoreResult<()> {
        match &mut self.storage {
            Storage::Sqlite(db) => {
                db.run("INSERT OR IGNORE INTO kesher_edges (from_id, to_id, kind) VALUES (?, ?, ?)", &edge_args(edge))?;
            }
            Storage::Json { data, .. } => {
                for key in ["fromId", "toId"] {
                    let id = edge.get(key);
                    if !collection(data, "records", "some")?.iter().any(|row| row.get("id") == id) {
                        return Err(format!("record not found: {}", js_string(id)));
                    }
                }
                let edges = collection_mut(data, "edges", "some")?;
                if edges.iter().any(|row| same_edge(row, edge)) {
                    return Ok(());
                }
                edges.push(pick(edge, ["fromId", "toId", "kind"]));
                self.save()?;
            }
        }
        Ok(())
    }

    /// Remove the edge matching all three fields.
    pub fn remove_edge(&mut self, from_id: &Value, to_id: &Value, kind: &Value) -> StoreResult<()> {
        match &mut self.storage {
            Storage::Sqlite(db) => {
                db.run("DELETE FROM kesher_edges WHERE from_id = ? AND to_id = ? AND kind = ?",
                    &[from_id.clone(), to_id.clone(), kind.clone()])?;
            }
            Storage::Json { data, .. } => {
                let edge = object([("fromId", from_id.clone()), ("toId", to_id.clone()), ("kind", kind.clone())]);
                collection_mut(data, "edges", "filter")?.retain(|row| !same_edge(row, &edge));
                self.save()?;
            }
        }
        Ok(())
    }

    /// List incoming and outgoing edges for a record.
    pub fn edges_of(&self, id: &Value) -> StoreResult<Vec<Value>> {
        match &self.storage {
            Storage::Sqlite(db) => Ok(db.all(
                "SELECT from_id, to_id, kind FROM kesher_edges WHERE from_id = ? OR to_id = ?",
                &[id.clone(), id.clone()],
            )?.iter().map(|row| object([
                ("fromId", field(row, "from_id")), ("toId", field(row, "to_id")), ("kind", field(row, "kind")),
            ])).collect()),
            Storage::Json { data, .. } => Ok(collection(data, "edges", "filter")?.iter()
                .filter(|row| row.get("fromId") == Some(id) || row.get("toId") == Some(id)).cloned().collect()),
        }
    }

    /// Add a token or update its prompt and requester on id conflict.
    pub fn add_input_token(&mut self, token: &Value) -> StoreResult<()> {
        match &mut self.storage {
            Storage::Sqlite(db) => {
                let created = non_null(token.get("createdAt")).cloned().unwrap_or_else(|| now(self.host));
                db.run(concat!(
                    "INSERT INTO kesher_input_tokens (id, task_id, prompt, requester, created_at) VALUES (?, ?, ?, ?, ?) ",
                    "ON CONFLICT(id) DO UPDATE SET prompt=excluded.prompt, requester=excluded.requester"
                ), &[field(token, "id"), field(token, "taskId"), field(token, "prompt"), field(token, "requester"), created])?;
            }
            Storage::Json { data, .. } => {
                let tokens = collection_mut(data, "tokens", "find")?;
                if let Some(row) = tokens.iter_mut().find(|row| row.get("id") == token.get("id")) {
                    for key in ["prompt", "requester"] {
                        if let Some(value) = token.get(key) {
                            set(row, key, value.clone());
                        } else if let Value::Obj(fields) = row {
                            fields.retain(|(name, _)| name != key);
                        }
                    }
                } else {
                    let mut row = pick(token, ["id", "taskId", "prompt", "requester"]);
                    let created = non_null(token.get("createdAt")).cloned().unwrap_or_else(|| now(self.host));
                    set(&mut row, "createdAt", created);
                    tokens.push(row);
                }
                self.save()?;
            }
        }
        Ok(())
    }

    /// Resolve a token once. A missing token is a no-op.
    pub fn resolve_input_token(&mut self, id: &Value) -> StoreResult<()> {
        match &mut self.storage {
            Storage::Sqlite(db) => {
                db.run("UPDATE kesher_input_tokens SET resolved_at = ? WHERE id = ? AND resolved_at IS NULL",
                    &[now(self.host), id.clone()])?;
            }
            Storage::Json { data, .. } => {
                if let Some(row) = collection_mut(data, "tokens", "find")?.iter_mut()
                    .find(|row| row.get("id") == Some(id) && row.get("resolvedAt").is_none())
                {
                    set(row, "resolvedAt", now(self.host));
                    self.save()?;
                }
            }
        }
        Ok(())
    }

    /// List a task's tokens, or all unresolved tokens when the task is omitted.
    pub fn input_tokens(&self, task_id: Option<&Value>) -> StoreResult<Vec<Value>> {
        let task_id = task_id.filter(|task| truthy(task));
        match &self.storage {
            Storage::Sqlite(db) => {
                let rows = match task_id {
                    Some(task) => db.all("SELECT * FROM kesher_input_tokens WHERE task_id = ? ORDER BY created_at", std::slice::from_ref(task)),
                    None => db.all("SELECT * FROM kesher_input_tokens WHERE resolved_at IS NULL ORDER BY created_at", &[]),
                }?;
                Ok(rows.iter().map(row_to_token).collect())
            }
            Storage::Json { data, .. } => {
                let mut rows: Vec<_> = collection(data, "tokens", "filter")?.iter().filter(|row| {
                    task_id.map_or_else(|| row.get("resolvedAt").is_none(), |task| row.get("taskId") == Some(task))
                }).cloned().collect();
                rows.sort_by(|a, b| numeric_cmp(a.get("createdAt"), b.get("createdAt")));
                Ok(rows)
            }
        }
    }

    /// Close the SQLite connection. JSON changes are saved by each mutation.
    pub fn close(self) -> StoreResult<()> {
        match self.storage {
            Storage::Sqlite(db) => db.close(),
            Storage::Json { .. } => Ok(()),
        }
    }

    fn save(&self) -> StoreResult<()> {
        let Storage::Json { file, data } = &self.storage else {
            unreachable!("only JSON stores save a file");
        };
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
        let mut previous = COUNTER.load(Ordering::Relaxed);
        let counter = loop {
            let next = (previous + 1) % MAX_SAFE_INTEGER;
            match COUNTER.compare_exchange_weak(previous, next, Ordering::Relaxed, Ordering::Relaxed) {
                Ok(_) => break next,
                Err(current) => previous = current,
            }
        };
        let mut name = file.file_name().expect("fixed file name").to_os_string();
        name.push(format!(".{}-{counter}.tmp", self.host.process_id()));
        let tmp = file.with_file_name(name);
        self.host.write_utf8(&tmp, &stringify(data), 0o600).map_err(|err| err.to_string())?;
        for attempt in 0.. {
            match self.host.rename(&tmp, file) {
                Ok(()) => return Ok(()),
                Err(err) if attempt < 20 && busy(&err) => {
                    self.host.wait(Duration::from_millis(25 + attempt * 25));
                }
                Err(err) => return Err(err.to_string()),
            }
        }
        unreachable!("rename returns after at most 21 attempts")
    }
}

fn busy(err: &io::Error) -> bool {
    err.kind() == io::ErrorKind::PermissionDenied
        || if cfg!(windows) { matches!(err.raw_os_error(), Some(32 | 33)) }
           else { err.raw_os_error() == Some(16) }
}

fn validate(input: RecordInput<'_>) -> StoreResult<(&Value, Vec<String>)> {
    let (input, invalid_meta) = match input {
        RecordInput::Json(value) => (value, false),
        RecordInput::UnserializableMeta(value) => (value, true),
    };
    if *input == Value::Null {
        return Err("Cannot read properties of null (reading 'id')".into());
    }
    let mut errors = Vec::new();
    if !non_empty_string(input.get("id")) {
        errors.push("id must be a non-empty string".into());
    }
    let kind = input.get("kind");
    if !matches!(kind.and_then(Value::as_str), Some("spec" | "change")) {
        errors.push(format!("invalid kind: {}", js_string(kind)));
    }
    if !non_empty_string(input.get("title")) {
        errors.push("title must be a non-empty string".into());
    }
    let state = input.get("state");
    if !valid_state(state) {
        errors.push(format!("invalid state: {}", js_string(state)));
    }
    if input.get("taskId").is_some_and(|v| v.as_str().is_none()) {
        errors.push("taskId must be a string when set".into());
    }
    if invalid_meta {
        errors.push("meta must be JSON-serializable".into());
    }
    Ok((input, errors))
}

fn non_empty_string(value: Option<&Value>) -> bool {
    value.and_then(Value::as_str).is_some_and(|text| !text.is_empty())
}

fn valid_state(value: Option<&Value>) -> bool {
    value.and_then(Value::as_str).is_some_and(|state| KESHER_TASK_STATES.contains(&state))
}

fn not_found(id: &Value) -> String {
    format!("record not found: {}", js_string(Some(id)))
}

fn edge_args(edge: &Value) -> [Value; 3] {
    [field(edge, "fromId"), field(edge, "toId"), field(edge, "kind")]
}

fn same_edge(a: &Value, b: &Value) -> bool {
    ["fromId", "toId", "kind"].iter().all(|key| a.get(key) == b.get(key))
}

fn row_to_record(row: &Value) -> Value {
    let mut record = object([
        ("id", Value::text(js_string(row.get("id")))), ("kind", field(row, "kind")),
        ("title", Value::text(js_string(row.get("title")))), ("state", field(row, "state")),
        ("createdAt", number(row.get("created_at"))), ("updatedAt", number(row.get("updated_at"))),
    ]);
    for (key, column) in [("taskId", "task_id"), ("meta", "meta")] {
        if let Some(value) = non_null(row.get(column)) {
            set(&mut record, key, Value::text(js_string(Some(value))));
        }
    }
    record
}

fn row_to_token(row: &Value) -> Value {
    let mut token = object([
        ("id", Value::text(js_string(row.get("id")))), ("taskId", Value::text(js_string(row.get("task_id")))),
        ("prompt", Value::text(js_string(row.get("prompt")))), ("requester", Value::text(js_string(row.get("requester")))),
        ("createdAt", number(row.get("created_at"))),
    ]);
    if let Some(value) = non_null(row.get("resolved_at")) {
        set(&mut token, "resolvedAt", number(Some(value)));
    }
    token
}

fn object<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn pick<const N: usize>(value: &Value, keys: [&str; N]) -> Value {
    Value::Obj(keys.into_iter().filter_map(|key| Some((key.into(), value.get(key)?.clone()))).collect())
}

fn field(value: &Value, key: &str) -> Value {
    value.get(key).cloned().unwrap_or(Value::Null)
}

fn set(object: &mut Value, key: &str, value: Value) {
    if let Value::Obj(fields) = object {
        if let Some((_, previous)) = fields.iter_mut().find(|(name, _)| name == key) {
            *previous = value;
        } else {
            fields.push((key.into(), value));
        }
    }
}

fn spread(value: Value) -> Vec<(String, Value)> {
    match value {
        Value::Obj(fields) => fields,
        Value::Arr(values) => values.into_iter().enumerate().map(|(i, v)| (i.to_string(), v)).collect(),
        Value::Str(text) => text.encode_utf16().enumerate().map(|(i, unit)| {
            (i.to_string(), Value::text(String::from_utf16_lossy(&[unit])))
        }).collect(),
        _ => Vec::new(),
    }
}

fn collection<'a>(data: &'a Value, key: &str, method: &str) -> StoreResult<&'a [Value]> {
    match data.get(key) {
        Some(Value::Arr(rows)) => Ok(rows),
        other => Err(collection_error(other, key, method)),
    }
}

fn collection_mut<'a>(
    data: &'a mut Value,
    key: &str,
    method: &str,
) -> StoreResult<&'a mut Vec<Value>> {
    let Value::Obj(members) = data else {
        unreachable!("the JSON store always spreads loaded data into an object");
    };
    match members.iter_mut().find(|(name, _)| name == key) {
        Some((_, Value::Arr(rows))) => Ok(rows),
        other => Err(collection_error(other.map(|(_, value)| &*value), key, method)),
    }
}

fn collection_error(value: Option<&Value>, key: &str, method: &str) -> String {
    match value {
        Some(Value::Null) => format!("Cannot read properties of null (reading '{method}')"),
        None => format!("Cannot read properties of undefined (reading '{method}')"),
        _ => format!("this.data.{key}.{method} is not a function"),
    }
}

fn non_null(value: Option<&Value>) -> Option<&Value> {
    value.filter(|value| **value != Value::Null)
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => false,
        Value::Str(text) => !text.is_empty(),
        Value::Num(_) => value.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        _ => true,
    }
}

fn now(host: &dyn SpecStoreHost) -> Value {
    Value::Num(host.now_ms().to_string())
}

fn number(value: Option<&Value>) -> Value {
    Value::number(as_number(value))
}

fn as_number(value: Option<&Value>) -> f64 {
    match value {
        Some(Value::Null | Value::Bool(false)) => 0.0,
        Some(Value::Bool(true)) => 1.0,
        Some(v) if v.as_f64().is_some() => v.as_f64().unwrap_or(f64::NAN),
        _ => {
            let text = js_string(value);
            let text = kesher_base::js::trim(&text);
            if text.is_empty() { 0.0 } else { text.parse().unwrap_or(f64::NAN) }
        }
    }
}

fn numeric_cmp(a: Option<&Value>, b: Option<&Value>) -> std::cmp::Ordering {
    as_number(a).partial_cmp(&as_number(b)).unwrap_or(std::cmp::Ordering::Equal)
}

fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Str(text)) => text.clone(),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(Value::Arr(values)) => values.iter().map(|v| {
            if *v == Value::Null { String::new() } else { js_string(Some(v)) }
        }).collect::<Vec<_>>().join(","),
        Some(value) => value.write(),
    }
}

fn stringify(value: &Value) -> String {
    javascript_value(value).write()
}

// JSON.parse retains the last value of a repeated key. JSON.stringify emits
// integer-index keys before other keys, which keep their insertion order.
fn javascript_value(value: &Value) -> Value {
    match value {
        Value::Obj(fields) => {
            let mut positions = HashMap::with_capacity(fields.len());
            let mut normalized: Vec<(String, Value)> = Vec::with_capacity(fields.len());
            for (key, value) in fields {
                let next = normalized.len();
                let slot = *positions.entry(key).or_insert(next);
                let value = javascript_value(value);
                if slot == next {
                    normalized.push((key.clone(), value));
                } else {
                    normalized[slot].1 = value;
                }
            }
            normalized.sort_by_key(|(key, _)| {
                key.parse::<u32>()
                    .ok()
                    .filter(|i| i.to_string() == *key)
                    .unwrap_or(u32::MAX)
            });
            Value::Obj(normalized)
        }
        Value::Arr(items) => Value::Arr(items.iter().map(javascript_value).collect()),
        Value::Num(_) => number(Some(value)),
        _ => value.clone(),
    }
}

fn invalid_json(text: &str) -> String {
    match kesher_base::js::trim(text) {
        "" => "Unexpected end of JSON input".into(),
        "{" => {
            let line = text.bytes().filter(|b| *b == b'\n').count() + 1;
            let column = text.rsplit('\n').next().unwrap_or("").encode_utf16().count() + 1;
            format!("Expected property name or '}}' in JSON at position {} (line {line} column {column})", text.encode_utf16().count())
        }
        _ => "Invalid JSON in kesher-specs.json".into(),
    }
}
