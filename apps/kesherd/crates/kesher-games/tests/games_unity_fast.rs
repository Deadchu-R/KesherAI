//! K139: Unity's fast path without a running editor answers as the TypeScript does on a made-up Hub
//! (tools/identity/fixtures/unity-fast.ts writes the fixture).
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use kesher_games::unity_fast::*;
use kesher_games::unity_hub::*;
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_else(|| panic!("no {k}"))
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(all)) => all,
        _ => &[],
    }
}

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn strings(all: &[String]) -> Value {
    Value::Arr(all.iter().map(Value::text).collect())
}

fn editor_value(e: &Editor) -> Value {
    let template = |t: &Template| {
        let mut fields = vec![("id", Value::text(&t.id))];
        if !t.version.is_empty() {
            fields.push(("version", Value::text(&t.version)));
        }
        fields.extend([("file", Value::text(&t.file)), ("kind", Value::text(t.kind))]);
        object(fields)
    };
    object(vec![("version", Value::text(&e.version)), ("exePath", Value::text(&e.exe)), ("templates", Value::Arr(e.templates.iter().map(template).collect()))])
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-unity-fast-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let root = std::fs::canonicalize(root).unwrap();
    let here = root.to_string_lossy().into_owned();
    let mask = |s: String| s.replace(&here, "ROOT");
    let places = Places { platform: "linux", home: root.clone(), app_data: None, config_home: None, program_files: None };
    let mut wrong = Vec::new();
    for (n, (_, case)) in golden::cases("games-unity-fast").iter().enumerate() {
        let got = match text(case, "fn") {
            "files" => {
                for file in items(case.get("files")) {
                    let pair = items(Some(file));
                    let path = root.join(pair[0].as_str().unwrap());
                    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                    std::fs::write(path, pair[1].as_str().unwrap().replace("ROOT", &here)).unwrap();
                }
                continue;
            }
            "editors" => mask(Value::Arr(find_editors(&places).iter().map(editor_value).collect()).write()),
            "new" => {
                let parent = text(case, "parent").replace("ROOT", &here);
                match new_project(text(case, "name"), &parent, text(case, "template"), text(case, "editor"), &root, &find_editors(&places)) {
                    Ok(p) => {
                        // The fake Unity of the fixture makes the folder.
                        std::fs::create_dir_all(p.path.join("Assets")).unwrap();
                        mask(object(vec![("path", Value::text(&*p.path.to_string_lossy())), ("version", Value::text(&p.version)), ("template", Value::text(&p.template)), ("exe", Value::text(&p.exe)), ("args", strings(&p.args))]).write())
                    }
                    Err(e) => mask(format!("error: {e}")),
                }
            }
            "scripts" => {
                let scripts: Vec<Value> = items(case.get("scripts"))
                    .iter()
                    .map(|s| match s.get("long").and_then(Value::as_f64) {
                        Some(long) => object(vec![("path", s.get("path").unwrap().clone()), ("code", Value::text("é".repeat(long as usize)))]),
                        None => s.clone(),
                    })
                    .collect();
                match checked_scripts(&root.join("Game"), &scripts) {
                    // The TypeScript goes on to the editor, which this fixture does not have.
                    Ok(files) => {
                        assert_eq!(files.len(), 2);
                        continue;
                    }
                    Err(e) => mask(format!("error: {e}")),
                }
            }
            "scene" => scene_actions(case.get("list")).map_or_else(|e| format!("error: {e}"), |a| Value::Arr(a).write()),
            "compiler" => Value::Arr(compiler_messages(text(case, "log"), case.get("max").and_then(Value::as_f64).unwrap() as usize)).write(),
            "ref" => parse_package_ref(text(case, "ref")).map_or("null".to_string(), |(id, version)| {
                let mut fields = vec![("id", Value::text(id))];
                if !version.is_empty() {
                    fields.push(("version", Value::text(version)));
                }
                object(fields).write()
            }),
            "manifest" => add_to_manifest(text(case, "manifest"), text(case, "id"), text(case, "version")).map_or_else(|e| format!("error: {e}"), |t| Value::Str(t).write()),
            "arg" => arg_path(text(case, "path")),
            "args" => Value::Arr(vec![strings(&create_project_args(text(case, "dir"), "/t.tgz")), strings(&warm_editor_args(text(case, "dir"), 4000, "tok"))]).write(),
            other => panic!("unknown case {other}"),
        };
        if got != text(case, "out") {
            wrong.push(format!("case {n}: rust {got:.700}\n  ts {:.700}", text(case, "out")));
        }
    }
    std::fs::remove_dir_all(&root).unwrap();
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn the_answer_words() {
    let error = Value::parse(r#"{"file":"A.cs","line":3,"column":4,"severity":"error","code":"CS1","message":"m"}"#).unwrap();
    assert_eq!(ready_text("open-editor", "ready", 600.0, &[]), "Unity is ready (your open Unity Editor). No compile errors.");
    assert_eq!(ready_text("started", "busy", 5.0, std::slice::from_ref(&error)), "Unity (a background editor KesherAI started) did not become ready within 5 s (state: busy).\nA.cs(3,4): error CS1: m");
    assert_eq!(preview_text(false, 1.5, &["Wrote x.".to_string()], &[error]), "Failed in 1.5 s.\n- Wrote x.\nCompile errors (fix and call again):\nA.cs(3,4): error CS1: m");
}
