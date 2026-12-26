//! `POST /v1/unity-fast`: the checks of Unity's fast path that need no running editor (K139,
//! [`crate::games::unity_fast`]). The body is JSON, `{"op": "new-project" | "scripts" | "scene-actions", ..}`:
//! - `new-project`: `name`, `parent`, `template`, `editor` -> `{path, exe, args, version, template}`; the app starts the program.
//! - `scripts`: `project`, `scripts: [{path, code}]` -> `[{abs, rel}]` (the app writes the files).
//! - `scene-actions`: `list` (may be absent) -> the checked actions.
//! - `add-package`: `ref`, `manifest` (the text of `Packages/manifest.json`) -> `{id, version, manifest}` (the app writes it).
//!
//! A refusal is a 409 with `{"error": text}`, the text the app throws. The warm editor and its link stay in the app (D5).

use std::path::Path;

use crate::games::engine_find;
use crate::games::unity_fast::{checked_scripts, new_project, scene_actions};
use crate::games::unity_hub::{add_to_manifest, parse_package_ref, Editor};
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::server::ServiceStatus;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/unity-fast", accept);

const MAX_BODY: usize = 8 * 1024 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, _: &ServiceStatus| answer(body)),
        _ => error_json(400, "a Content-Length of at most 8 MiB is required"),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn answer(body: &[u8]) -> (u16, String) {
    let Some(request) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body("the body is not JSON")) };
    let editors = if str_of(&request, "op") == "new-project" { engine_find::unity() } else { Vec::new() };
    run(&request, engine_find::home().as_deref(), &editors)
}

/// One request; `home` and `editors` (newest first) are what `new-project` looks at.
fn run(request: &Value, home: Option<&Path>, editors: &[Editor]) -> (u16, String) {
    let refused = |message: String| (409, object(vec![("error", Value::text(message))]).write());
    match str_of(request, "op") {
        "new-project" => {
            let Some(home) = home else { return (503, error_body("this computer has no home folder")) };
            match new_project(str_of(request, "name"), str_of(request, "parent"), str_of(request, "template"), str_of(request, "editor"), home, editors) {
                Ok(p) => {
                    let args = p.args.iter().map(Value::text).collect();
                    let out = object(vec![
                        ("path", Value::text(&*p.path.to_string_lossy())),
                        ("exe", Value::text(&p.exe)),
                        ("args", Value::Arr(args)),
                        ("version", Value::text(&p.version)),
                        ("template", Value::text(&p.template)),
                    ]);
                    (200, out.write())
                }
                Err(message) => refused(message),
            }
        }
        "scripts" => {
            let list = match request.get("scripts") {
                Some(Value::Arr(a)) => a.as_slice(),
                _ => &[],
            };
            match checked_scripts(Path::new(str_of(request, "project")), list) {
                Ok(files) => {
                    let rows = files.iter().map(|(abs, rel, _)| object(vec![("abs", Value::text(&*abs.to_string_lossy())), ("rel", Value::text(rel))]));
                    (200, Value::Arr(rows.collect()).write())
                }
                Err(message) => refused(message),
            }
        }
        "scene-actions" => match scene_actions(request.get("list")) {
            Ok(actions) => (200, Value::Arr(actions).write()),
            Err(message) => refused(message),
        },
        "add-package" => add_package(str_of(request, "ref"), str_of(request, "manifest")),
        _ => (400, error_body("op is new-project, scripts, scene-actions or add-package")),
    }
}

/// `add-package`: the manifest text with the package added (nothing is written; the app writes the file).
fn add_package(reference: &str, manifest: &str) -> (u16, String) {
    let refused = |message: String| (409, object(vec![("error", Value::text(message))]).write());
    let Some((id, version)) = parse_package_ref(reference) else {
        return refused(format!("\"{reference}\" is not a package id (e.g. com.unity.cinemachine or com.unity.cinemachine@3.1.2)."));
    };
    match add_to_manifest(manifest, &id, &version) {
        Ok(text) => (200, object(vec![("id", Value::text(&id)), ("version", Value::text(&version)), ("manifest", Value::text(text))]).write()),
        Err(message) => refused(message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(json: &str, editors: &[Editor]) -> (u16, String) {
        run(&Value::parse(json).unwrap(), Some(&std::env::temp_dir()), editors)
    }

    #[test]
    fn checks_scene_actions_like_the_app() {
        assert_eq!(ask(r#"{"op":"scene-actions"}"#, &[]), (200, "[]".to_string()));
        let (code, body) = ask(r#"{"op":"scene-actions","list":[{"type":"save_scene"}]}"#, &[]);
        assert_eq!((code, body.as_str()), (200, r#"[{"type":"save_scene"}]"#));
        let (code, body) = ask(r#"{"op":"scene-actions","list":[{"type":"nope"}]}"#, &[]);
        assert_eq!(code, 409);
        assert!(body.contains("Action 1: type is open_scene, create_primitive or save_scene."), "{body}");
    }

    #[test]
    fn refuses_a_bad_script_and_a_bad_name_and_an_unknown_op() {
        // The folder only has to exist; the refusal comes before anything is written.
        let dir = std::env::temp_dir();
        let json = format!(r#"{{"op":"scripts","project":{},"scripts":[{{"path":"Assets/a.txt","code":"x"}}]}}"#, Value::text(&*dir.to_string_lossy()).write());
        let (code, body) = ask(&json, &[]);
        assert_eq!(code, 409);
        assert!(body.contains("only code files"), "{body}");
        let (code, body) = ask(r#"{"op":"new-project","name":"!bad"}"#, &[]);
        assert_eq!(code, 409);
        assert!(body.contains("Use a name with letters"), "{body}");
        assert_eq!(ask(r#"{"op":"nope"}"#, &[]).0, 400);
    }

    #[test]
    fn adds_a_package_to_manifest_text() {
        let (code, body) = ask(r#"{"op":"add-package","ref":"com.unity.cinemachine@3.1.2","manifest":"{\"dependencies\":{}}"}"#, &[]);
        assert_eq!(code, 200);
        let v = Value::parse(&body).unwrap();
        assert_eq!(str_of(&v, "id"), "com.unity.cinemachine");
        assert_eq!(str_of(&v, "version"), "3.1.2");
        assert_eq!(str_of(&v, "manifest"), "{\n  \"dependencies\": {\n    \"com.unity.cinemachine\": \"3.1.2\"\n  }\n}\n");
        let (code, body) = ask(r#"{"op":"add-package","ref":"com.unity.x","manifest":"{}"}"#, &[]);
        assert_eq!(code, 409);
        assert!(body.contains("Give a version for com.unity.x"), "{body}");
        let (code, body) = ask(r#"{"op":"add-package","ref":"Bad Ref","manifest":"{}"}"#, &[]);
        assert_eq!(code, 409);
        assert!(body.contains("is not a package id"), "{body}");
    }
}
