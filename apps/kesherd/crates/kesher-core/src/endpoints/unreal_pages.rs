//! `POST /v1/unreal-pages`: the Blueprint page's changes with Unreal closed (K141, [`crate::games::unreal_pages`]): a
//! change made on the page and its undo and redo. The body is JSON, `{"op": "enqueue" | "undo" | "redo", "path":
//! Blueprint, "graph": tab, "ops": [..]}`. The live editor link stays in the app (D5). An error of the change is a 409
//! with `{"error": text}`, as the app throws it.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::games::unreal_bridge::UnrealBridge;
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::server::ServiceStatus;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/unreal-pages", accept);

const MAX_BODY: usize = 4 * 1024 * 1024;

type Redo = Vec<(String, Vec<Value>)>;

/// What Undo took back, kept between requests (the app keeps its own when kesherd is off).
static REDO: Mutex<Redo> = Mutex::new(Vec::new());

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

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
    let (code, out, kept) = run(&app.join("unreal"), &request, std::mem::take(&mut *redo));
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

fn now() -> (String, f64) {
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() * 1000.0);
    (crate::games::unreal_bridge::iso(ms), ms)
}

/// Does one request on the data folder `dir` (`<data>/unreal`): the status, the body and the changes taken back.
fn run(dir: &std::path::Path, request: &Value, redo: Redo) -> (u16, String, Redo) {
    let mut bridge = UnrealBridge::new(dir.to_path_buf(), "Unreal Editor", Box::new(unique_id), Box::new(now));
    bridge.redo = redo;
    let path = str_of(request, "path");
    let op = str_of(request, "op");
    let reply = if !matches!(op, "enqueue" | "undo" | "redo") {
        (400, error_body("op is enqueue, undo or redo"))
    } else if path.is_empty() {
        (400, error_body("path is needed"))
    } else if op == "enqueue" {
        let ops = match request.get("ops") {
            Some(Value::Arr(ops)) => ops.as_slice(),
            _ => &[],
        };
        match bridge.enqueue_edit(path, str_of(request, "graph"), ops) {
            Ok(done) => (200, done.write()),
            Err(message) => (409, object(vec![("error", Value::text(message))]).write()),
        }
    } else {
        match bridge.undo_queued(path, op == "redo") {
            Ok(done) => (200, object(vec![("done", Value::Bool(done))]).write()),
            Err(message) => (409, object(vec![("error", Value::text(message))]).write()),
        }
    };
    (reply.0, reply.1, std::mem::take(&mut bridge.redo))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(dir: &std::path::Path, json: &str, redo: Redo) -> (u16, String, Redo) {
        run(dir, &Value::parse(json).unwrap(), redo)
    }

    #[test]
    fn answers_with_nothing_known_and_declines_a_bad_request() {
        let dir = std::env::temp_dir().join(format!("kesher-up-{}", std::process::id()));
        let (code, body, redo) = ask(&dir, r#"{"op":"enqueue","path":"/Game/A.A","graph":"EventGraph","ops":[]}"#, Vec::new());
        assert_eq!(code, 409);
        assert!(body.contains("Open the project in Unreal once"), "{body}");
        let (code, body, redo) = ask(&dir, r#"{"op":"undo","path":"/Game/A.A"}"#, redo);
        assert_eq!((code, body.as_str()), (200, r#"{"done":false}"#));
        let (code, body, redo) = ask(&dir, r#"{"op":"redo","path":"/Game/A.A"}"#, redo);
        assert_eq!((code, body.as_str()), (200, r#"{"done":false}"#));
        assert_eq!(ask(&dir, r#"{"op":"undo"}"#, redo.clone()).0, 400);
        assert_eq!(ask(&dir, r#"{"op":"nope","path":"x"}"#, redo).0, 400);
        assert!(!dir.exists(), "nothing was written");
    }
}
