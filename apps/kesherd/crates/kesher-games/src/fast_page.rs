//! Unity's fast path without a running editor (K139, [`super::unity_fast`]): `POST /v1/unity-fast` brings the request
//! here. `{"op": "new-project" | "scripts" | "scene" | "ready-text" | "preview-text", ...}`. The warm editor and its link
//! stay in the app (D5); this only checks what is sent and words what is said, as `unity-fast.ts` does. A refused request
//! is a 409 `{"error": text}`, the text the app throws.

use std::path::Path;

use super::unity_fast::{checked_scripts, new_project, preview_text, ready_text, scene_actions};
use super::unity_hub::Editor;
use kesher_core::json::Value;
use kesher_core::protocol::error_body;

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn object(members: Vec<(&str, Value)>) -> String {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect()).write()
}

fn refused(result: Result<String, String>) -> (u16, String) {
    match result {
        Ok(body) => (200, body),
        Err(e) => (409, error_body(&e)),
    }
}

/// One request. `editors` looks for the installed editors, newest first; only a new project asks for them.
pub(super) fn answer(request: &Value, editors: &dyn Fn() -> Vec<Editor>) -> (u16, String) {
    match str_of(request, "op") {
        "new-project" => {
            let home = str_of(request, "home");
            if home.is_empty() {
                return (400, error_body("home is needed"));
            }
            let made = new_project(str_of(request, "name"), str_of(request, "parent"), str_of(request, "template"), str_of(request, "editor"), Path::new(home), &editors());
            refused(made.map(|p| {
                object(vec![
                    ("path", Value::text(p.path.to_string_lossy())),
                    ("exe", Value::text(p.exe)),
                    ("args", Value::Arr(p.args.into_iter().map(Value::text).collect())),
                    ("version", Value::text(p.version)),
                    ("template", Value::text(p.template)),
                ])
            }))
        }
        "scripts" => {
            let project = str_of(request, "project");
            if project.is_empty() {
                return (400, error_body("project is needed"));
            }
            refused(checked_scripts(Path::new(project), list(request, "scripts")).map(|files| {
                let rows = files.into_iter().map(|(abs, rel, code)| Value::Obj(vec![("abs".into(), Value::text(abs.to_string_lossy())), ("rel".into(), Value::text(rel)), ("code".into(), Value::text(code))]));
                object(vec![("files", Value::Arr(rows.collect()))])
            }))
        }
        "scene" => refused(scene_actions(request.get("list")).map(|a| object(vec![("actions", Value::Arr(a))]))),
        "ready-text" => {
            let said = ready_text(str_of(request, "how"), str_of(request, "state"), request.get("seconds").and_then(Value::as_f64).unwrap_or(0.0), list(request, "errors"));
            (200, object(vec![("text", Value::text(said))]))
        }
        "preview-text" => {
            let steps: Vec<String> = list(request, "steps").iter().filter_map(|s| s.as_str().map(str::to_string)).collect();
            let success = request.get("success") == Some(&Value::Bool(true));
            let said = preview_text(success, request.get("seconds").and_then(Value::as_f64).unwrap_or(0.0), &steps, list(request, "errors"));
            (200, object(vec![("text", Value::text(said))]))
        }
        _ => (400, error_body("op is new-project, scripts, scene, ready-text or preview-text")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(body: &str) -> (u16, Value) {
        let (code, out) = answer(&Value::parse(body).unwrap(), &Vec::new);
        (code, Value::parse(&out).unwrap())
    }

    #[test]
    fn a_new_project_without_an_editor_is_refused_in_the_apps_words() {
        let home = std::env::temp_dir();
        let body = format!("{{\"op\":\"new-project\",\"name\":\"A\",\"parent\":{},\"home\":{}}}", Value::text(home.to_string_lossy()).write(), Value::text(home.to_string_lossy()).write());
        let (code, v) = ask(&body);
        assert_eq!(code, 409);
        assert_eq!(str_of(&v, "error"), "No Unity editor was found (Unity Hub's editor folders). Install one with Unity Hub.");
    }

    #[test]
    fn scene_actions_are_checked_and_a_bad_one_is_refused() {
        let (code, v) = ask(r#"{"op":"scene","list":[{"type":"save_scene"}]}"#);
        assert_eq!((code, list(&v, "actions").len()), (200, 1));
        let (code, v) = ask(r#"{"op":"scene","list":[{"type":"jump"}]}"#);
        assert_eq!((code, str_of(&v, "error")), (409, "Action 1: type is open_scene, create_primitive or save_scene."));
    }

    #[test]
    fn the_words_are_the_apps() {
        let (_, v) = ask(r#"{"op":"ready-text","how":"open-editor","state":"ready","seconds":600,"errors":[]}"#);
        assert_eq!(str_of(&v, "text"), "Unity is ready (your open Unity Editor). No compile errors.");
        let (_, v) = ask(r#"{"op":"preview-text","success":true,"seconds":1.5,"steps":["Wrote x."],"errors":[]}"#);
        assert_eq!(str_of(&v, "text"), "Success in 1.5 s.\n- Wrote x.");
    }

    #[test]
    fn an_unknown_op_or_a_missing_project_is_a_400() {
        assert_eq!(ask(r#"{"op":"x"}"#).0, 400);
        assert_eq!(ask(r#"{"op":"scripts"}"#).0, 400);
    }
}
