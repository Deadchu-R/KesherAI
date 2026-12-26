//! `POST /v1/unity-graphs`: the Visual Scripting page with Unity closed (K137, [`crate::games::unity_graphs`]): the saved
//! copy of a graph with the waiting changes on top, whether Unity saved the graph's file since, the queue, and a change
//! made on the page with its undo and redo. The body is JSON, `{"op": "graph" | "check" | "queue" | "enqueue" | "undo" |
//! "redo", "folder": project, "path": graph, "graph": tab, "ops": [..]}`. Asking a running Unity and the queue's sync
//! stay in the app (D5). A graph with no usable copy answers `null`: the app reads it itself. An error of the change
//! is a 409 with `{"error": text}`, as the app throws it.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::games::unity_graphs::{Redo, UnityGraphs};
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::server::ServiceStatus;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/unity-graphs", accept);

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

const MAX_BODY: usize = 4 * 1024 * 1024;

/// What Undo took back, kept between requests (the app keeps its own when kesherd is off).
static REDO: Mutex<Redo> = Mutex::new(Vec::new());

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, answer),
        _ => error_json(400, "a Content-Length of at most 4 MiB is required"),
    }
}

fn answer(body: &[u8], status: &ServiceStatus) -> (u16, String) {
    let Some(app) = status.app.as_ref() else { return (503, error_body("no data folder")) };
    let Some(request) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body("the body is not JSON")) };
    let mut redo = REDO.lock().unwrap_or_else(|e| e.into_inner());
    let (code, out, kept) = run(&app.join("unity"), &request, std::mem::take(&mut *redo));
    *redo = kept;
    (code, out)
}

fn unique_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let mixed = nanos ^ (u128::from(n) << 96);
    let h = format!("{mixed:032x}");
    format!("{}-{}-4{}-8{}-{}", &h[..8], &h[8..12], &h[13..16], &h[17..20], &h[20..32])
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() * 1000.0)
}

/// Does one request on the data folder `dir` (`<data>/unity`): the status, the body and the changes taken back.
fn run(dir: &std::path::Path, request: &Value, redo: Redo) -> (u16, String, Redo) {
    let mut graphs = UnityGraphs::new(dir.to_path_buf(), Box::new(unique_id), Box::new(now_ms)).with_redo(redo);
    let (folder, path) = (str_of(request, "folder"), str_of(request, "path"));
    let op = str_of(request, "op");
    let needs_path = matches!(op, "graph" | "check" | "enqueue" | "undo" | "redo");
    let reply = if folder.is_empty() || (needs_path && path.is_empty()) {
        (400, error_body("folder and path are needed"))
    } else {
        match op {
            "graph" => (200, graphs.offline_graph(folder, path).unwrap_or(Value::Null).write()),
            "check" => (200, graphs.check_saved(folder, path).write()),
            "queue" => (200, Value::Arr(graphs.queue()).write()),
            "enqueue" => match graphs.enqueue_edit(folder, path, str_of(request, "graph"), match request.get("ops") {
                Some(Value::Arr(ops)) => ops,
                _ => &[],
            }) {
                Ok(done) => (200, done.write()),
                Err(message) => (409, object(vec![("error", Value::text(message))]).write()),
            },
            "undo" | "redo" => match graphs.undo_queued(folder, path, op == "redo") {
                Ok(done) => (200, object(vec![("done", Value::Bool(done))]).write()),
                Err(message) => (409, object(vec![("error", Value::text(message))]).write()),
            },
            _ => (400, error_body("op is graph, check, queue, enqueue, undo or redo")),
        }
    };
    (reply.0, reply.1, graphs.into_redo())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(dir: &std::path::Path, json: &str, redo: Redo) -> (u16, String, Redo) {
        run(dir, &Value::parse(json).unwrap(), redo)
    }

    #[test]
    fn answers_without_a_saved_copy_and_declines_a_bad_request() {
        let dir = std::env::temp_dir().join(format!("kesher-ug-{}", std::process::id()));
        let (code, body, redo) = ask(&dir, r#"{"op":"graph","folder":"/p","path":"Assets/A.asset"}"#, Vec::new());
        assert_eq!((code, body.as_str()), (200, "null"));
        let (code, body, redo) = ask(&dir, r#"{"op":"check","folder":"/p","path":"Assets/A.asset"}"#, redo);
        assert_eq!((code, body.as_str()), (200, r#"{"editor":false,"same":true,"pending":0}"#));
        let (code, body, redo) = ask(&dir, r#"{"op":"queue","folder":"/p"}"#, redo);
        assert_eq!((code, body.as_str()), (200, "[]"));
        let (code, body, redo) = ask(&dir, r#"{"op":"enqueue","folder":"/p","path":"Assets/A.asset","graph":"g","ops":[]}"#, redo);
        assert_eq!(code, 409);
        assert!(body.contains("Open this graph once with Unity open"), "{body}");
        let (code, body, redo) = ask(&dir, r#"{"op":"undo","folder":"/p","path":"Assets/A.asset"}"#, redo);
        assert_eq!((code, body.as_str()), (200, r#"{"done":false}"#));
        assert_eq!(ask(&dir, r#"{"op":"check","folder":"/p"}"#, redo.clone()).0, 400);
        assert_eq!(ask(&dir, r#"{"op":"nope","folder":"/p","path":"x"}"#, redo).0, 400);
        assert!(!dir.exists(), "nothing was written");
    }
}
