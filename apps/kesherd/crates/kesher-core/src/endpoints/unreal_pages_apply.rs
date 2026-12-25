//! `POST /v1/unreal-pages/apply`: the Blueprint page's change with the editor closed, queued as `enqueueEdit` of
//! unreal-bridge.ts does (K141). The undo and redo of it are `unreal_pages_undo.rs`; both use [`with_bridge`].

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::games::unreal_bridge::{iso, UnrealBridge};
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/unreal-pages/apply", accept);

const MAX_BODY: usize = 1024 * 1024;

/// The most operations of one change, as the route in the app cuts them.
const MAX_OPS: usize = 500;

/// Changes taken back with Undo, kept between requests (the TypeScript keeps them in its bridge), and the lock that
/// lets one change at a time use the queue file.
static REDO: Mutex<Vec<(String, Vec<Value>)>> = Mutex::new(Vec::new());

fn random_id() -> String {
    let hex = |_| format!("{:016x}", RandomState::new().build_hasher().finish());
    let (a, b) = (hex(0), hex(1));
    format!("{}-{}-{}-{}-{}", &a[..8], &a[8..12], &a[12..], &b[..4], &b[4..])
}

fn now() -> (String, f64) {
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64);
    (iso(ms), ms)
}

/// Runs `work` on the app's Unreal bridge folder (`unreal` in the data folder) with the kept redo changes. The editor
/// is never started or asked: the connection is never open here.
pub(super) fn with_bridge<T>(app: &Path, work: impl FnOnce(&mut UnrealBridge) -> T) -> T {
    let mut redo = REDO.lock().unwrap_or_else(|e| e.into_inner());
    let mut bridge = UnrealBridge::new(app.join("unreal"), "Unreal Editor", Box::new(random_id), Box::new(now));
    bridge.redo = std::mem::take(&mut *redo);
    let answer = work(&mut bridge);
    *redo = std::mem::take(&mut bridge.redo);
    answer
}

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, status| apply(body, status.app.as_deref())),
        _ => error_json(400, "a Content-Length of at most 1 MiB is required"),
    }
}

fn apply(body: &[u8], app: Option<&Path>) -> (u16, String) {
    let Some(body) = std::str::from_utf8(body).ok().and_then(Value::parse) else {
        return (400, error_body("the body is JSON"));
    };
    let (Some(path), Some(Value::Arr(ops))) = (body.get("path").and_then(Value::as_str).filter(|p| !p.is_empty()), body.get("ops")) else {
        return (400, error_body("Send the Blueprint and the operations."));
    };
    let graph = body.get("graph").and_then(Value::as_str).unwrap_or("");
    let Some(app) = app else { return (503, error_body("this kesherd has no app data folder")) };
    let ops = &ops[..ops.len().min(MAX_OPS)];
    match with_bridge(app, |bridge| bridge.enqueue_edit(path, graph, ops)) {
        Ok(answer) => (200, answer.write()),
        Err(message) => (409, error_body(&message)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_refused() {
        for bad in ["", "[]", "{}", r#"{"path":"/Game/B.B"}"#, r#"{"path":"","ops":[]}"#, r#"{"path":"/Game/B.B","ops":{}}"#] {
            assert_eq!(apply(bad.as_bytes(), None).0, 400, "{bad}");
        }
        assert_eq!(apply(br#"{"path":"/Game/B.B","ops":[]}"#, None).0, 503);
    }

    #[test]
    fn an_unknown_project_is_a_409_with_the_apps_words() {
        let dir = std::env::temp_dir().join(format!("kesherd-unreal-apply-{}", random_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (status, body) = apply(br#"{"path":"/Game/B.B","graph":"EventGraph","ops":[]}"#, Some(&dir));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(status, 409);
        assert!(body.contains("Open the project in Unreal once"), "{body}");
    }

    #[test]
    fn ids_look_like_uuids() {
        let id = random_id();
        assert_eq!(id.len(), 36, "{id}");
        assert_ne!(id, random_id());
    }
}
