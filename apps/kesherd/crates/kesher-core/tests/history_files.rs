//! The file history store answers as the TypeScript's `FileHistoryStore` does: replays `fixtures/history_files.jsonl`,
//! which packages/core/src/history-files.identity.test.ts writes. Each case runs its ops on one store in a
//! temporary folder, then the folder's files are compared as text.

mod golden;

use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::history_files::{open_history_store, FileHistoryStore, HistoryStoreChoice};
use kesher_core::json::{Value, Wire};
use kesher_core::store::api::*;

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-history-files-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn listing(root: &Path) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let mut entries: Vec<_> = fs::read_dir(&dir).unwrap().flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let path = e.path();
            if path.is_dir() {
                stack.push(path);
            } else {
                let bytes = fs::read(&path).unwrap();
                let text = String::from_utf8(bytes).map_or_else(|_| "<gzip>".to_string(), |s| s);
                out.push((path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/"), text));
            }
        }
    }
    out.sort();
    out
}

fn run_case(case: &Value) -> Value {
    let input = case.get("in").unwrap();
    let root = scratch("case");
    if let Some(Value::Obj(files)) = input.get("files") {
        for (path, text) in files {
            let full = root.join(path);
            fs::create_dir_all(full.parent().unwrap()).unwrap();
            fs::write(&full, text.as_str().unwrap()).unwrap();
        }
    }
    let mut store = FileHistoryStore::new(root.clone());
    let mut results = Vec::new();
    let Value::Arr(ops) = input.get("ops").unwrap().clone() else { panic!("ops") };
    for op in &ops {
        let name = op.get("op").unwrap().as_str().unwrap();
        let result: Result<Value, String> = match name {
            "put" => store.put(item_from(op.get("item").unwrap())).map(|_| Value::Null),
            "remove" => store.remove(HistoryKind::from_value(op.get("kind").unwrap()).unwrap(), op.get("id").unwrap().as_str().unwrap()).map(|_| Value::Null),
            "get" => store.get(HistoryKind::from_value(op.get("kind").unwrap()).unwrap(), op.get("id").unwrap().as_str().unwrap()).map(|v| v.map_or(Value::Null, |v| v.to_value())),
            "list" => store.list(&query_from(op.get("query"))).map(|v| Value::Arr(v.into_iter().map(|s| s.to_value()).collect())),
            "stamps" => store.stamps(HistoryKind::from_value(op.get("kind").unwrap()).unwrap()).map(|m| Value::Obj(m.into_iter().map(|(k, v)| (k, Value::text(v))).collect())),
            "changes" => store.changes(&changes_from(op.get("query"))).map(|p| p.to_value()),
            "restart" => {
                store = FileHistoryStore::new(root.clone());
                Ok(Value::Null)
            }
            _ => panic!("unknown op {name}"),
        };
        if matches!(name, "put" | "remove" | "restart") {
            if let Err(e) = result {
                results.push(Value::Obj(vec![("error".to_string(), Value::text(&e))]));
            }
        } else {
            results.push(result.map_err(|e| Value::Obj(vec![("error".to_string(), Value::text(&e))])).unwrap_or_else(|v| v));
        }
    }
    let files = listing(&root);
    let _ = fs::remove_dir_all(&root);
    Value::Obj(vec![
        ("results".to_string(), Value::Arr(results)),
        ("files".to_string(), Value::Arr(files.into_iter().map(|(k, v)| Value::Arr(vec![Value::text(k), Value::text(v)])).collect())),
    ])
}

fn item_from(v: &Value) -> HistoryItem {
    HistoryItem::from_value(v).unwrap()
}

fn query_from(v: Option<&Value>) -> HistoryQuery {
    let Some(v) = v else { return HistoryQuery::default() };
    HistoryQuery {
        kind: v.get("kind").and_then(HistoryKind::from_value),
        q: v.get("q").and_then(Value::as_str).map(str::to_string),
        before: v.get("before").and_then(Value::as_str).map(str::to_string),
        limit: v.get("limit").and_then(Value::as_f64).map(|n| n as usize),
    }
}

fn changes_from(v: Option<&Value>) -> HistoryChangesQuery {
    let Some(v) = v else { return HistoryChangesQuery::default() };
    HistoryChangesQuery {
        since: v.get("since").and_then(Value::as_f64).map(|n| n as u64).unwrap_or(0),
        limit: v.get("limit").and_then(Value::as_f64).map(|n| n as usize),
        max_bytes: v.get("maxBytes").and_then(Value::as_f64).map(|n| n as usize),
    }
}

#[test]
fn history_files_identity() {
    for (line, case) in golden::cases("history_files") {
        let got = run_case(&case);
        assert_eq!(got.write(), case.get("out").unwrap().write(), "case {line}");
    }
}

#[test]
fn open_history_store_picks_files_without_sqlite() {
    let root = scratch("choice");
    let choice = open_history_store(&root, false).unwrap();
    assert_eq!(choice.backend(), "files");
    assert!(matches!(choice, HistoryStoreChoice::Files(_)));
    let _ = fs::remove_dir_all(&root);
}
