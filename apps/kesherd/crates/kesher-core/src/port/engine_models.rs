//! The guards of the model routes of `routes/engine.ts` (K62, part): `GET /api/models/suggest`,
//! `GET /api/models/load-settings`, `POST /api/models/calibrate` and `POST /api/models/fit`. Each answers what the
//! TypeScript answers before it touches the engine, with the same status and body: an unknown tool, a model path outside
//! the models folder and the folders the owner added, a file that is not a GGUF, and "a chat model that is not the
//! built-in engine gets no suggestion". Everything past those guards (hardware, the engine's state, the calibration
//! run, `llama-fit-params`, the saved settings) stays in the app, so the route declines and the app answers it. No
//! program is run and no model is loaded here.

use std::path::{Path, PathBuf};

use crate::api::{Host, Json, Request, Response};
use crate::download;
use crate::engines::gguf::{inside_any, looks_like_gguf};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/models/suggest", handle: suggest },
    Route { method: "GET", pattern: "/api/models/load-settings", handle: |r, h| guarded(r.query("path"), h, None, "Only models in KesherAI's models folder or a folder you added") },
    Route { method: "POST", pattern: "/api/models/calibrate", handle: |r, h| guarded(body_path(r), h, Some("Calibration runs on GGUF files"), "Only models in KesherAI's models folder or a folder you added can be calibrated") },
    Route { method: "POST", pattern: "/api/models/fit", handle: |r, h| guarded(body_path(r), h, Some("The memory check runs on GGUF files"), "Only models in KesherAI's models folder or a folder you added can be checked") },
];

/// `modelPath` of the body (`None` when absent); a body or a value of another kind is read by the app.
fn body_path(request: &Request<'_>) -> Result<Option<String>, Response> {
    if request.body.is_empty() {
        return Ok(None);
    }
    match request.json().ok_or_else(Response::declined)?.get("modelPath") {
        None | Some(Json::Null) => Ok(None),
        Some(Json::Str(path)) => Ok(Some(path.clone())),
        Some(_) => Err(Response::declined()),
    }
}

/// The folders a model may be read from: the models folder, and `modelFolders` of the app's settings.
fn model_folders(host: &dyn Host) -> Option<Vec<PathBuf>> {
    let mut folders = vec![download::root_folder(host.data_dir()?, "models")?];
    if let Some(Json::Arr(list)) = host.config()?.get("modelFolders") {
        folders.extend(list.iter().filter_map(|f| f.get("folder").and_then(Json::as_str)).map(PathBuf::from));
    }
    Some(folders)
}

/// 400 for a path outside the folders (and, with `gguf`, for a file that is not one); otherwise the app answers.
fn guarded(path: Result<Option<String>, Response>, host: &dyn Host, gguf: Option<&str>, outside: &str) -> Response {
    let path = match path {
        Ok(path) => path.unwrap_or_default(),
        Err(declined) => return declined,
    };
    let Some(folders) = model_folders(host) else { return Response::declined() };
    if !Path::new(&path).is_absolute() || !inside_any(Path::new(&path), &folders) {
        return Response::error(400, outside);
    }
    match gguf {
        Some(message) if !looks_like_gguf(&path) => Response::error(400, message),
        _ => Response::declined(),
    }
}

/// `GET /api/models/suggest`: 400 for an unknown tool, `{"suggestion":null}` when the chat model is not the built-in
/// engine's; the suggestion itself needs the hardware and the engine, so the app makes it.
fn suggest(request: &Request<'_>, host: &dyn Host) -> Response {
    let tool = match request.query("tool") {
        Ok(tool) => tool,
        Err(declined) => return declined,
    };
    if !matches!(tool.as_deref(), Some("study" | "chat-report" | "code")) {
        return Response::error(400, "Unknown tool.");
    }
    let active = host.config().and_then(|c| c.get("activeModels")?.get("chat")?.as_str().map(str::to_owned));
    match active {
        Some(a) if !a.is_empty() && !a.starts_with("llamacpp/") => Response::ok(&Json::Obj(vec![("suggestion".into(), Json::Null)])),
        _ => Response::declined(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol;

    struct Fake(PathBuf, Json);
    impl Host for Fake {
        fn data_dir(&self) -> Option<&Path> {
            Some(&self.0)
        }
        fn config(&self) -> Option<Json> {
            Some(self.1.clone())
        }
    }

    fn call(host: &Fake, method: &str, target: &str, body: &str) -> Response {
        let head = protocol::parse_request(format!("{method} {target} HTTP/1.1").as_bytes()).unwrap();
        let request = Request { head: &head, params: vec![], body: body.into() };
        let pattern = target.split('?').next().unwrap();
        (ROUTES.iter().find(|r| r.method == method && r.pattern == pattern).unwrap().handle)(&request, host)
    }

    fn host(name: &str, config: &str) -> (Fake, PathBuf) {
        let dir = std::env::temp_dir().join(format!("kesherd-engine-models-{}-{name}", std::process::id()));
        std::fs::create_dir_all(dir.join("models")).unwrap();
        (Fake(dir.clone(), Json::parse(config).unwrap()), dir)
    }

    #[test]
    fn suggest_checks_the_tool_and_the_chat_model_kind() {
        let (h, dir) = host("a", r#"{"activeModels":{"chat":"openai/gpt"}}"#);
        let r = call(&h, "GET", "/api/models/suggest?tool=nope", "");
        assert_eq!((r.status, r.body.as_str()), (400, r#"{"error":"Unknown tool."}"#));
        assert_eq!(call(&h, "GET", "/api/models/suggest", "").status, 400);
        let r = call(&h, "GET", "/api/models/suggest?tool=study", "");
        assert_eq!((r.status, r.body.as_str()), (200, r#"{"suggestion":null}"#));
        let (h, _) = host("a", r#"{"activeModels":{"chat":"llamacpp/x.gguf"}}"#);
        assert_eq!(call(&h, "GET", "/api/models/suggest?tool=code", "").status, Response::declined().status);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn model_paths_are_checked_like_the_app_checks_them() {
        let (h, dir) = host("b", r#"{"modelFolders":[]}"#);
        let outside = r#"{"error":"Only models in KesherAI's models folder or a folder you added can be calibrated"}"#;
        let r = call(&h, "POST", "/api/models/calibrate", r#"{"modelPath":"/elsewhere/a.gguf"}"#);
        assert_eq!((r.status, r.body.as_str()), (400, outside));
        assert_eq!(call(&h, "POST", "/api/models/fit", "").status, 400);
        let inside = dir.join("models").join("notes.txt");
        std::fs::write(&inside, "hello").unwrap();
        let body = Json::Obj(vec![("modelPath".into(), Json::text(inside.to_string_lossy()))]).write();
        let r = call(&h, "POST", "/api/models/fit", &body);
        assert_eq!((r.status, r.body.as_str()), (400, r#"{"error":"The memory check runs on GGUF files"}"#));
        let good = dir.join("models").join("m.gguf");
        std::fs::write(&good, "x").unwrap();
        let body = Json::Obj(vec![("modelPath".into(), Json::text(good.to_string_lossy()))]).write();
        assert_eq!(call(&h, "POST", "/api/models/calibrate", &body).status, Response::declined().status);
        assert_eq!(call(&h, "GET", "/api/models/load-settings?path=%2Fx%2Fy.gguf", "").status, 400);
        std::fs::remove_dir_all(dir).ok();
    }
}
