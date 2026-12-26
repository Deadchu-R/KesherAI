//! The Blueprint page's changes with the editor closed, as kesherd's routes answer them (K141): `POST
//! /v1/unreal-edit` is `routes/unreal.ts` `/apply` and `POST /v1/unreal-undo` its `/undo` and `/redo`, with the same
//! status and body. The live editor link stays in the app, which asks only when the editor is not connected. The
//! work is [`super::unreal_pages`]; this holds what a request needs around it (the store folder, ids, the clock and
//! the redo stacks, which outlive one request as `UnrealBridge.redoStack` does).

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::path::Path;
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use super::unreal_bridge::{iso, UnrealBridge};
use crate::json::Value;
use crate::protocol::error_body;

/// The most operations one request applies (the route's own cap).
const MAX_OPS: usize = 500;

/// Changes taken back with undo, per project and Blueprint.
static REDO: Mutex<Vec<(String, Vec<Value>)>> = Mutex::new(Vec::new());

/// A unique id in the shape of `randomUUID` (only its first eight characters are used).
fn new_id() -> String {
    let part = || format!("{:016x}", RandomState::new().build_hasher().finish());
    let (a, b) = (part(), part());
    format!("{}-{}-4{}-8{}-{}", &a[..8], &a[8..12], &a[12..15], &b[..3], &b[3..15])
}

fn now() -> (String, f64) {
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64);
    (iso(ms), ms)
}

/// Runs `work` on a bridge over the app's Unreal store, with the redo stacks kept between requests.
fn with_bridge<T>(app: &Path, work: impl FnOnce(&mut UnrealBridge) -> T) -> T {
    let mut kept = REDO.lock().unwrap_or_else(PoisonError::into_inner);
    let mut bridge = UnrealBridge::new(app.join("unreal"), "Unreal Editor", Box::new(new_id), Box::new(now));
    bridge.redo = std::mem::take(&mut *kept);
    let done = work(&mut bridge);
    *kept = std::mem::take(&mut bridge.redo);
    done
}

/// `/apply` with Unreal closed: 409 and the message when the change cannot be tried, else one result per operation.
pub fn edit(app: &Path, body: &Value) -> (u16, String) {
    let path = body.get("path").and_then(Value::as_str).unwrap_or("");
    let graph = body.get("graph").and_then(Value::as_str).unwrap_or("");
    let Some(Value::Arr(ops)) = body.get("ops").filter(|_| !path.is_empty()) else {
        return (400, error_body("Send the Blueprint and the operations."));
    };
    let ops = &ops[..ops.len().min(MAX_OPS)];
    match with_bridge(app, |b| b.enqueue_edit(path, graph, ops)) {
        Ok(answer) => (200, answer.write()),
        Err(message) => (409, error_body(&message)),
    }
}

/// `/undo` and `/redo` with Unreal closed.
pub fn undo(app: &Path, body: &Value) -> (u16, String) {
    let path = body.get("path").and_then(Value::as_str).unwrap_or("");
    let redo = body.get("redo") == Some(&Value::Bool(true));
    if path.is_empty() {
        return (400, error_body("Send the Blueprint."));
    }
    match with_bridge(app, |b| b.undo_queued(path, redo)) {
        Ok(true) => (200, "{\"ok\":true,\"queued\":true}".to_string()),
        Ok(false) => (409, error_body(if redo { "Nothing to redo." } else { "Nothing waiting to undo for this Blueprint." })),
        Err(message) => (500, error_body(&message)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("kesher-offline-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn body(text: &str) -> Value {
        Value::parse(text).unwrap()
    }

    #[test]
    fn a_request_without_a_blueprint_or_operations_is_refused() {
        let app = folder("bad");
        assert_eq!(edit(&app, &body(r#"{"ops":[]}"#)).0, 400);
        assert_eq!(edit(&app, &body(r#"{"path":"/Game/A.A"}"#)).0, 400);
        assert_eq!(undo(&app, &body("{}")).0, 400);
        let _ = std::fs::remove_dir_all(&app);
    }

    #[test]
    fn an_unknown_project_answers_as_the_typescript_does() {
        let app = folder("unknown");
        let (status, text) = edit(&app, &body(r#"{"path":"/Game/A.A","graph":"EventGraph","ops":[{"op":"add","type":"branch"}]}"#));
        assert_eq!(status, 409);
        assert!(text.contains("Open the project in Unreal once"), "{text}");
        let (status, text) = undo(&app, &body(r#"{"path":"/Game/NoSuch.NoSuch"}"#));
        assert_eq!((status, text.as_str()), (409, r#"{"error":"Nothing waiting to undo for this Blueprint."}"#));
        let (status, text) = undo(&app, &body(r#"{"path":"/Game/NoSuch.NoSuch","redo":true}"#));
        assert_eq!((status, text.as_str()), (409, r#"{"error":"Nothing to redo."}"#));
        let _ = std::fs::remove_dir_all(&app);
    }

    #[test]
    fn a_change_is_queued_undone_and_redone() {
        let app = folder("flow");
        let store = app.join("unreal");
        std::fs::create_dir_all(&store).unwrap();
        std::fs::write(store.join("last.json"), r#"{"last":"Game"}"#).unwrap();
        let path = "/Game/BP_Flow.BP_Flow";
        // A Blueprint made on the page and not yet in Unreal has a starter copy from its waiting `create`.
        let create = format!(r#"[{{"kind":"create","project":"Game","path":"{path}","parent":"Actor","id":"c1","at":"2026-01-01T00:00:00.000Z"}}]"#);
        std::fs::write(store.join("queue.json"), create).unwrap();
        let asked = body(&format!(r#"{{"path":"{path}","graph":"EventGraph","ops":[{{"op":"add","type":"branch"}}]}}"#));
        let (status, text) = edit(&app, &asked);
        assert_eq!(status, 200, "{text}");
        assert!(text.contains(r#""queued":true"#), "{text}");
        let again = body(&format!(r#"{{"path":"{path}"}}"#));
        assert_eq!(undo(&app, &again), (200, r#"{"ok":true,"queued":true}"#.to_string()));
        assert_eq!(undo(&app, &again).0, 409);
        let redo = body(&format!(r#"{{"path":"{path}","redo":true}}"#));
        assert_eq!(undo(&app, &redo).0, 200);
        assert_eq!(undo(&app, &redo).0, 409);
        let _ = std::fs::remove_dir_all(&app);
    }
}
