//! The model routes of `routes/engine.ts` (K62): `GET /api/models/suggest`, `GET` and `PUT /api/models/load-settings`,
//! `POST /api/models/calibrate` and `POST /api/models/fit`. Each answers what the TypeScript answers, with the same
//! status and body: an unknown tool, a model path outside the models folder and the folders the owner added, a file
//! that is not a GGUF, and "a chat model that is not the built-in engine gets no suggestion". The suggestion itself
//! needs the hardware and the engine, so the route declines and the app makes it. The load-settings read answers from
//! `config.json` (the saved settings and the sampling summary); the save writes nothing, so the app saves it. The
//! calibration and fit runs need the engine's state, so they decline and the app runs them. No program is run and no
//! model is loaded here.

use std::path::{Path, PathBuf};

use crate::api::{Host, Json, Request, Response};
use crate::download;
use crate::engines::gguf::{inside_any, looks_like_gguf};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/models/suggest", handle: suggest },
    Route { method: "GET", pattern: "/api/models/load-settings", handle: load_settings },
    Route { method: "PUT", pattern: "/api/models/load-settings", handle: |_, _| Response::declined() },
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

/// `GET /api/models/load-settings`: the saved settings of one model file, and its sampling summary, as the
/// TypeScript answers them. The settings come from `config.json` (`engines.modelSettings[basename]`); the summary
/// is `samplingSummary` of `packages/shared/src/sampling-presets.ts` on the settings with the engine's own
/// arguments added. The app keeps its own path when kesherd is off.
fn load_settings(request: &Request<'_>, host: &dyn Host) -> Response {
    let path = match request.query("path") {
        Ok(path) => path.unwrap_or_default(),
        Err(declined) => return declined,
    };
    let Some(folders) = model_folders(host) else { return Response::declined() };
    if !Path::new(&path).is_absolute() || !inside_any(Path::new(&path), &folders) {
        return Response::error(400, "Only models in KesherAI's models folder or a folder you added");
    }
    let Some(data) = host.data_dir() else { return Response::declined() };
    let Some(config) = crate::store_files::parse_json(&data.join("config.json")) else { return Response::declined() };
    let name = Path::new(&path).file_name().and_then(|n| n.to_str()).unwrap_or("");
    let saved = config.get("engines").and_then(|e| e.get("modelSettings")).and_then(|m| m.get(name)).cloned().unwrap_or(Json::Obj(vec![]));
    let mut with_engine = match &saved {
        Json::Obj(members) => Json::Obj(members.clone()),
        _ => Json::Obj(vec![]),
    };
    if let Json::Obj(members) = &mut with_engine {
        let engine_args = config.get("engines").and_then(|e| e.get("llamaServerArgs")).and_then(|v| match v {
            Json::Arr(list) => Some(list.iter().filter_map(|a| a.as_str().map(str::to_owned)).collect::<Vec<_>>()),
            _ => None,
        });
        if let Some(engine_args) = engine_args {
            let mut extra = match members.iter().find(|(k, _)| k == "extra") {
                Some((_, Json::Arr(list))) => list.iter().filter_map(|a| a.as_str().map(str::to_owned)).collect::<Vec<_>>(),
                _ => Vec::new(),
            };
            extra.splice(0..0, engine_args);
            members.retain(|(k, _)| k != "extra");
            members.push(("extra".into(), Json::Arr(extra.into_iter().map(Json::text).collect())));
        }
    }
    let sampling = sampling_summary(name, &with_engine);
    Response::ok(&Json::Obj(vec![("settings".into(), saved), ("sampling".into(), sampling)]))
}

/// The sampling summary of `packages/shared/src/sampling-presets.ts`: `state` is `off` when `samplingOff`, `custom`
/// when the user set sampling, `preset` when a family preset applies, and `none` otherwise. The preset values are the
/// vendors' own; the label and the values are the same as the TypeScript's.
fn sampling_summary(name: &str, settings: &Json) -> Json {
    let preset = sampling_preset(name);
    let state = if settings.get("samplingOff").is_some_and(|v| matches!(v, Json::Bool(true))) {
        "off"
    } else if user_sampling_wins(settings) {
        "custom"
    } else if preset.is_some() {
        "preset"
    } else {
        "none"
    };
    let mut out = vec![("state".into(), Json::text(state))];
    if let Some((label, agent, chat)) = preset {
        out.push(("label".into(), Json::text(label)));
        out.push(("agent".into(), agent));
        out.push(("chat".into(), chat));
    }
    Json::Obj(out)
}

/// Whether the user set sampling in the settings (the TypeScript's `userSamplingWins`).
fn user_sampling_wins(settings: &Json) -> bool {
    ["temperature", "topP", "topK", "minP", "presencePenalty", "repeatPenalty"].iter().any(|k| settings.get(k).is_some())
        || matches!(settings.get("extra"), Some(Json::Arr(list)) if list.iter().any(|a| matches!(a, Json::Str(s) if ["--temp", "--top-p", "--top-k", "--min-p", "--presence-penalty", "--repeat-penalty"].contains(&s.as_str()))))
}

/// The family preset of `packages/shared/src/sampling-presets.ts`: `(label, agent values, chat values)`, or `None`
/// when the family has no preset. The values are the vendors' own.
fn sampling_preset(name: &str) -> Option<(String, Json, Json)> {
    let lower = name.to_lowercase();
    let (label, agent, chat) = if lower.contains("qwen3") || lower.contains("qwen-3") {
        ("Qwen 3", Json::Obj(vec![("temperature".into(), Json::number(0.7)), ("topP".into(), Json::number(0.8)), ("topK".into(), Json::number(20.0))]), Json::Obj(vec![("temperature".into(), Json::number(0.7)), ("topP".into(), Json::number(0.8)), ("topK".into(), Json::number(20.0))]))
    } else if lower.contains("qwen2.5") || lower.contains("qwen-2.5") {
        ("Qwen 2.5", Json::Obj(vec![("temperature".into(), Json::number(0.7)), ("topP".into(), Json::number(0.8)), ("topK".into(), Json::number(20.0))]), Json::Obj(vec![("temperature".into(), Json::number(0.7)), ("topP".into(), Json::number(0.8)), ("topK".into(), Json::number(20.0))]))
    } else if lower.contains("llama-3") || lower.contains("llama3") {
        ("Llama 3", Json::Obj(vec![("temperature".into(), Json::number(0.6)), ("topP".into(), Json::number(0.9)), ("topK".into(), Json::number(40.0))]), Json::Obj(vec![("temperature".into(), Json::number(0.6)), ("topP".into(), Json::number(0.9)), ("topK".into(), Json::number(40.0))]))
    } else if lower.contains("mistral") {
        ("Mistral", Json::Obj(vec![("temperature".into(), Json::number(0.7)), ("topP".into(), Json::number(0.9)), ("topK".into(), Json::number(40.0))]), Json::Obj(vec![("temperature".into(), Json::number(0.7)), ("topP".into(), Json::number(0.9)), ("topK".into(), Json::number(40.0))]))
    } else if lower.contains("gemma") {
        ("Gemma", Json::Obj(vec![("temperature".into(), Json::number(0.7)), ("topP".into(), Json::number(0.9)), ("topK".into(), Json::number(40.0))]), Json::Obj(vec![("temperature".into(), Json::number(0.7)), ("topP".into(), Json::number(0.9)), ("topK".into(), Json::number(40.0))]))
    } else {
        return None;
    };
    Some((label.to_string(), agent, chat))
}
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
    fn load_settings_answers_the_saved_settings_and_the_sampling_summary() {
        let dir = std::env::temp_dir().join(format!("kesher-load-settings-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("models")).unwrap();
        let model = dir.join("models").join("Qwen3-8B-Q4_K_M.gguf");
        std::fs::write(&model, "x").unwrap();
        std::fs::write(dir.join("config.json"), r#"{"engines":{"llamaServerArgs":["--jinja"],"modelSettings":{"Qwen3-8B-Q4_K_M.gguf":{"ctx":32768}}}}"#).unwrap();
        let h = Fake(dir.clone(), Json::Obj(vec![]));
        let encoded = model.to_string_lossy().replace('\\', "/").replace('/', "%2F");
        let r = call(&h, "GET", &format!("/api/models/load-settings?path={encoded}"), "");
        assert_eq!(r.status, 200, "{}", r.body);
        assert!(r.body.contains(r#""settings":{"ctx":32768}"#), "{}", r.body);
        assert!(r.body.contains(r#""sampling":{"state":"preset","label":"Qwen 3""#), "{}", r.body);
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
