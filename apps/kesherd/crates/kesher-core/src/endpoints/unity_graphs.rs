//! `POST /v1/unity-graphs`: the saved graphs and the queue of Unity changes with Unity closed
//! ([`crate::games::unity_graphs`]).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::games::unity_graphs::UnityGraphs;
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::server::ServiceStatus;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/unity-graphs", accept);

const MAX_BODY: usize = 1024 * 1024;

/// Changes taken back with Undo, kept between requests (the TypeScript keeps them in the app's memory too).
static REDO: Mutex<Vec<(String, Vec<Value>)>> = Mutex::new(Vec::new());
static COUNTER: AtomicU64 = AtomicU64::new(0);

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, handle),
        _ => error_json(400, "a Content-Length of at most 1 MiB is required"),
    }
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() * 1000.0)
}

fn new_id() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    format!("{nanos:x}{:x}", COUNTER.fetch_add(1, Ordering::Relaxed))
}

fn with(mut answer: Value, found: bool) -> String {
    if let Value::Obj(members) = &mut answer {
        members.insert(0, ("found".to_string(), Value::Bool(found)));
    }
    answer.write()
}

fn handle(body: &[u8], status: &ServiceStatus) -> (u16, String) {
    let Some(app) = status.app.as_deref() else { return (503, error_body("this kesherd has no app data folder")) };
    let Some(req) = Value::parse(&String::from_utf8_lossy(body)) else { return (400, error_body("the body is not JSON")) };
    let text = |key: &str| req.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    let (action, folder, path) = (text("action"), text("folder"), text("path"));
    if folder.is_empty() || !path.starts_with("Assets/") {
        return (400, error_body("folder and an Assets/ path are required"));
    }
    let mut redo = REDO.lock().unwrap_or_else(|e| e.into_inner());
    let mut graphs = UnityGraphs::new(app.join("unity"), Box::new(new_id), Box::new(now_ms)).with_redo(std::mem::take(&mut *redo));
    let reply = match action.as_str() {
        "graph" => match graphs.offline_graph(&folder, &path) {
            Some(v) => (200, with(v, true)),
            None => (200, with(Value::Obj(Vec::new()), false)),
        },
        "check" => (200, with(graphs.check_saved(&folder, &path), true)),
        "queue" => {
            let ops = match req.get("ops") {
                Some(Value::Arr(ops)) => ops.clone(),
                _ => Vec::new(),
            };
            match graphs.enqueue_edit(&folder, &path, &text("graph"), &ops) {
                Ok(v) => (200, with(v, true)),
                Err(e) => (409, error_body(&e)),
            }
        }
        "undo" => match graphs.undo_queued(&folder, &path, req.get("redo") == Some(&Value::Bool(true))) {
            Ok(done) => (200, with(Value::Obj(vec![("done".to_string(), Value::Bool(done))]), true)),
            Err(e) => (409, error_body(&e)),
        },
        _ => (400, error_body("action is graph, check, queue or undo")),
    };
    *redo = graphs.into_redo();
    reply
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn status(dir: &std::path::Path) -> ServiceStatus {
        ServiceStatus::new(std::sync::Arc::new(crate::launcher::LauncherStatus::default())).app_dir(dir.to_path_buf())
    }

    #[test]
    fn a_graph_without_a_copy_is_not_found_and_a_queue_without_one_is_refused() {
        let dir = std::env::temp_dir().join(format!("kesherd-ug-{}", new_id()));
        fs::create_dir_all(&dir).unwrap();
        let s = status(&dir);
        let ask = |b: &str| handle(b.as_bytes(), &s);
        let (code, text) = ask(r#"{"action":"graph","folder":"C:/P","path":"Assets/a.asset"}"#);
        assert_eq!((code, text.as_str()), (200, r#"{"found":false}"#));
        let (code, text) = ask(r#"{"action":"queue","folder":"C:/P","path":"Assets/a.asset","graph":"g","ops":[]}"#);
        assert_eq!(code, 409);
        assert!(text.contains("Open this graph once"));
        let (_, text) = ask(r#"{"action":"undo","folder":"C:/P","path":"Assets/a.asset"}"#);
        assert_eq!(text, r#"{"found":true,"done":false}"#);
        assert_eq!(ask(r#"{"action":"x","folder":"C:/P","path":"Assets/a"}"#).0, 400);
        assert_eq!(ask(r#"{"action":"graph","folder":"C:/P","path":"../a"}"#).0, 400);
        let _ = fs::remove_dir_all(&dir);
    }
}
