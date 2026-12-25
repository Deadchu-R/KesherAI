//! `POST /v1/unreal-pages/undo`: Undo and Redo of the Blueprint page with the editor closed, as `undoQueued` of
//! unreal-bridge.ts does (K141). The change itself is `unreal_pages_apply.rs`.

use std::path::Path;

use super::unreal_pages_apply::with_bridge;
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/unreal-pages/undo", accept);

const MAX_BODY: usize = 64 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, status| undo(body, status.app.as_deref())),
        _ => error_json(400, "a Content-Length of at most 64 KiB is required"),
    }
}

fn undo(body: &[u8], app: Option<&Path>) -> (u16, String) {
    let Some(body) = std::str::from_utf8(body).ok().and_then(Value::parse) else {
        return (400, error_body("the body is JSON"));
    };
    let Some(path) = body.get("path").and_then(Value::as_str).filter(|p| !p.is_empty()) else {
        return (400, error_body("Send the Blueprint."));
    };
    let redo = matches!(body.get("redo"), Some(Value::Bool(true)));
    let Some(app) = app else { return (503, error_body("this kesherd has no app data folder")) };
    match with_bridge(app, |bridge| bridge.undo_queued(path, redo)) {
        Ok(done) => (200, Value::Obj(vec![("done".to_string(), Value::Bool(done))]).write()),
        Err(message) => (409, error_body(&message)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_refused() {
        for bad in ["", "[]", "{}", r#"{"path":""}"#] {
            assert_eq!(undo(bad.as_bytes(), None).0, 400, "{bad}");
        }
        assert_eq!(undo(br#"{"path":"/Game/B.B"}"#, None).0, 503);
    }

    #[test]
    fn an_unknown_project_has_nothing_to_undo() {
        let dir = std::env::temp_dir().join(format!("kesherd-unreal-undo-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let answers = [undo(br#"{"path":"/Game/B.B"}"#, Some(&dir)), undo(br#"{"path":"/Game/B.B","redo":true}"#, Some(&dir))];
        let _ = std::fs::remove_dir_all(&dir);
        for answer in answers {
            assert_eq!(answer, (200, r#"{"done":false}"#.to_string()));
        }
    }
}
