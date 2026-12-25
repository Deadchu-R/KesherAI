//! The checks in front of the `/api/models/*` routes of packages/core/src/routes/engine.ts (K62, part): the model
//! suggestion (`GET /api/models/suggest`), the load settings (`GET`/`PUT /api/models/load-settings`), the memory check
//! (`POST /api/models/fit`) and the calibration (`POST /api/models/calibrate`). Each is answered here only where the
//! TypeScript answers from its arguments and the settings file alone, with the same status and body:
//!
//! - `suggest`: 400 `Unknown tool.`; `{"suggestion":null}` when the chat model is not the built-in engine's.
//! - `load-settings`, `fit`, `calibrate`: 400 for a model path outside the models folder and the folders the user added,
//!   and, for `fit` and `calibrate`, for a file that is not GGUF.
//!
//! Everything that needs the running engine, the hardware, the saved calibrations or a program (the suggestion's
//! speeds, the plan of `llama-fit-params`, the bench run, the sampling summary, the saved settings) is declined, and the
//! app answers it. No program is started here and no model is loaded; kesherd writes nothing.

use std::path::{Path, PathBuf};

use crate::api::{Host, Json, Request, Response};
use crate::download::root_folder;
use crate::engines::gguf::{inside_any, looks_like_gguf};
use crate::store_files::parse_json;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/models/suggest", handle: |req, host| suggest(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/models/load-settings", handle: |req, host| load_settings(req, host).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/models/load-settings", handle: |req, host| put_load_settings(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/models/fit", handle: |req, host| gguf_only(req, host, FIT).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/models/calibrate", handle: |req, host| gguf_only(req, host, CALIBRATE).unwrap_or_else(Response::declined) },
];

/// The words of the two refusals that differ between `fit` and `calibrate`.
struct Wording {
    folder_error: &'static str,
    gguf_error: &'static str,
}

const FIT: Wording = Wording {
    folder_error: "Only models in KesherAI's models folder or a folder you added can be checked",
    gguf_error: "The memory check runs on GGUF files",
};
const CALIBRATE: Wording = Wording {
    folder_error: "Only models in KesherAI's models folder or a folder you added can be calibrated",
    gguf_error: "Calibration runs on GGUF files",
};
const LOAD_SETTINGS_ERROR: &str = "Only models in KesherAI's models folder or a folder you added";

/// The app's settings file, read for the answer only.
fn config(host: &dyn Host) -> Option<Json> {
    parse_json(&host.data_dir()?.join("config.json"))
}

/// The folders a model may be in: the models folder and the ones the user added (`allowedModelPath`).
fn model_folders(host: &dyn Host, config: &Json) -> Option<Vec<PathBuf>> {
    let mut folders = vec![root_folder(host.data_dir()?, "models")?];
    match config.get("modelFolders") {
        None => {}
        Some(Json::Arr(items)) => {
            for item in items {
                folders.push(PathBuf::from(item.get("folder")?.as_str()?));
            }
        }
        Some(_) => return None,
    }
    Some(folders)
}

/// The body's path value: `Ok("")` when absent (as `?? ""`), `None` (decline) when the body or the value is another shape.
fn body_path(request: &Request<'_>, key: &str) -> Option<String> {
    if request.body.iter().all(u8::is_ascii_whitespace) {
        return Some(String::new());
    }
    match request.json()?.get(key) {
        None | Some(Json::Null) => Some(String::new()),
        Some(value) => Some(value.as_str()?.to_string()),
    }
}

/// Whether the path is inside an allowed folder; an empty path is not.
fn allowed(host: &dyn Host, config: &Json, path: &str) -> Option<bool> {
    let folders = model_folders(host, config)?;
    Some(!path.is_empty() && inside_any(Path::new(path), &folders))
}

fn suggest(request: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let tool = request.query("tool").ok()?;
    if !matches!(tool.as_deref(), Some("study" | "chat-report" | "code")) {
        return Some(Response::error(400, "Unknown tool."));
    }
    let config = config(host)?;
    let active = config.get("activeModels")?.get("chat")?.as_str()?;
    (!active.starts_with("llamacpp/")).then(|| Response::ok(&Json::Obj(vec![("suggestion".into(), Json::Null)])))
}

fn load_settings(request: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let path = request.query("path").ok()?.unwrap_or_default();
    let config = config(host)?;
    (!allowed(host, &config, &path)?).then(|| Response::error(400, LOAD_SETTINGS_ERROR))
}

fn put_load_settings(request: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let path = body_path(request, "path")?;
    let config = config(host)?;
    (!allowed(host, &config, &path)?).then(|| Response::error(400, LOAD_SETTINGS_ERROR))
}

/// `fit` and `calibrate`: the two refusals of the arguments; a model that passes both is the app's.
fn gguf_only(request: &Request<'_>, host: &dyn Host, wording: Wording) -> Option<Response> {
    let path = body_path(request, "modelPath")?;
    let config = config(host)?;
    if !allowed(host, &config, &path)? {
        return Some(Response::error(400, wording.folder_error));
    }
    (!looks_like_gguf(&path)).then(|| Response::error(400, wording.gguf_error))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;
    use crate::protocol;

    /// A data folder with this `config.json`.
    fn host(name: &str, config: &str) -> FakeHost {
        let dir = std::env::temp_dir().join(format!("kesherd-engine-models-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), config).unwrap();
        FakeHost { data: Some(dir), ..FakeHost::default() }
    }

    fn call(host: &FakeHost, method: &str, target: &str, body: &str) -> Response {
        let head = protocol::parse_request(format!("{method} {target} HTTP/1.1").as_bytes()).unwrap();
        let request = Request { head: &head, params: Vec::new(), body: body.into() };
        let path = target.split('?').next().unwrap();
        let route = ROUTES.iter().find(|r| r.method == method && r.pattern == path).unwrap();
        (route.handle)(&request, host)
    }

    fn json_path(path: &Path) -> String {
        Json::text(path.to_string_lossy()).write()
    }

    #[test]
    fn suggest_refuses_an_unknown_tool_and_skips_a_chat_model_of_another_provider() {
        let host = host("suggest", r#"{"activeModels":{"chat":"anthropic/x"}}"#);
        let unknown = call(&host, "GET", "/api/models/suggest?tool=nope", "");
        assert_eq!((unknown.status, unknown.body.as_str()), (400, r#"{"error":"Unknown tool."}"#));
        assert_eq!(call(&host, "GET", "/api/models/suggest", "").status, 400);
        let none = call(&host, "GET", "/api/models/suggest?tool=code&lang=he", "");
        assert_eq!((none.status, none.body.as_str()), (200, r#"{"suggestion":null}"#));
        let local = self::host("suggest-local", r#"{"activeModels":{"chat":"llamacpp/m.gguf"}}"#);
        assert_eq!(call(&local, "GET", "/api/models/suggest?tool=study", "").status, 503, "the hardware is the app's");
    }

    #[test]
    fn a_path_outside_the_folders_is_refused_and_one_inside_is_left_to_the_app() {
        let host = host("paths", r#"{"modelFolders":[{"folder":"/extra/models","source":"user"}]}"#);
        let app = host.data.clone().unwrap();
        let inside = app.join("models").join("a.gguf");
        let message = |wording: &Wording| Response::error(400, wording.folder_error).body;
        for (target, wording) in [("/api/models/fit", &FIT), ("/api/models/calibrate", &CALIBRATE)] {
            let out = call(&host, "POST", target, r#"{"modelPath":"/elsewhere/a.gguf"}"#);
            assert_eq!((out.status, out.body), (400, message(wording)));
            assert_eq!(call(&host, "POST", target, "{}").status, 400, "no path");
            let bad = call(&host, "POST", target, &format!(r#"{{"modelPath":{}}}"#, json_path(&app.join("models").join("a.bin"))));
            assert_eq!((bad.status, bad.body), (400, Response::error(400, wording.gguf_error).body), "not GGUF");
            let ok = call(&host, "POST", target, &format!(r#"{{"modelPath":{}}}"#, json_path(&inside)));
            assert_eq!(ok.status, 503, "a GGUF file is the app's");
            assert_eq!(call(&host, "POST", target, r#"{"modelPath":"/extra/models/b.gguf"}"#).status, 503, "an added folder");
            assert_eq!(call(&host, "POST", target, r#"{"modelPath":5}"#).status, 503, "another shape");
        }
        let get = call(&host, "GET", "/api/models/load-settings?path=%2Felsewhere%2Fa.gguf", "");
        assert_eq!((get.status, get.body.as_str()), (400, r#"{"error":"Only models in KesherAI's models folder or a folder you added"}"#));
        assert_eq!(call(&host, "PUT", "/api/models/load-settings", r#"{"path":"/elsewhere/a.gguf"}"#).status, 400);
        assert_eq!(call(&host, "PUT", "/api/models/load-settings", &format!(r#"{{"path":{}}}"#, json_path(&inside))).status, 503);
        std::fs::remove_dir_all(app).unwrap();
    }
}
