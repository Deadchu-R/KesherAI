//! The Godot code against its TypeScript (K145).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::fs;
use std::path::PathBuf;

use kesher_games::godot::*;
use kesher_core::json::{Value, Wire};

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn list(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    }
}

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-godot-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn matches_typescript() {
    for (number, (line, case)) in golden::cases("games-godot").into_iter().enumerate() {
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = |k: &str| input.get(k).and_then(Value::as_str).unwrap();
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "errors" => Value::Arr(parse_godot_errors(text("text")).iter().map(Diagnostic::to_value).collect()),
            "format" => {
                let ran = Ran { code: input.get("code").and_then(Value::as_f64).unwrap() as i32, out: text("out").into(), timed_out: input.get("timedOut") == Some(&Value::Bool(true)) };
                Value::text(format_godot_run(&GodotRun::of(&ran)))
            }
            "project" => Value::text(project_godot_text(text("name"))),
            "ext" => ext_resource_paths(text("text")).to_value(),
            "paths" => project_paths(text("text")).to_value(),
            "check" => {
                let root = temp(&number.to_string());
                let Some(Value::Obj(files)) = input.get("files") else { panic!("files") };
                for (path, body) in files {
                    fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
                    fs::write(root.join(path), body.as_str().unwrap()).unwrap();
                }
                let check = check_godot_project(&root).unwrap();
                fs::remove_dir_all(&root).unwrap();
                let link = |(from, to): &(String, String)| obj(vec![("from", Value::text(from)), ("to", Value::text(to))]);
                let value = obj(vec![
                    ("scanned", Value::number(check.scanned as f64)),
                    ("skipped", Value::number(check.skipped as f64)),
                    ("broken", Value::Arr(check.broken.iter().map(link).collect())),
                    ("truncated", Value::Bool(check.truncated)),
                ]);
                Value::Arr(vec![value, Value::text(describe_godot_check(&check))])
            }
            "plugin" => Value::text(enable_plugin(text("text"), "\"p\"")),
            "prune" => prune_class_db(input.get("raw").unwrap(), Some("4.3"), "T"),
            "info" => Value::text(class_info_text(input.get("info").unwrap())),
            "tool" => {
                let mut calls = Vec::new();
                let reply = input.get("reply").unwrap().clone();
                let error = input.get("error").and_then(Value::as_str).map(str::to_string);
                let result = editor_tool(text("name"), input.get("input").unwrap(), &mut |cmd, args| {
                    calls.push(Value::Arr(vec![Value::text(cmd), args.clone()]));
                    error.clone().map_or_else(|| Ok(reply.clone()), Err)
                })
                .unwrap();
                let (ok, said) = match result {
                    Ok(t) => (true, t),
                    Err(t) => (false, t),
                };
                obj(vec![("ok", Value::Bool(ok)), ("text", Value::text(said)), ("calls", Value::Arr(calls))])
            }
            "synthesize" => {
                let said = match synthesize_ops(&list(input.get("nodes")), text("parent")) {
                    Err(e) => e,
                    Ok((ops, _)) => {
                        // The tool's preview is `JSON.stringify(ops, null, 2)`.
                        let path = temp(&number.to_string()).join("ops.json");
                        save_class_db_cache(&path, &Value::Arr(ops.clone())).unwrap();
                        let shown = fs::read_to_string(&path).unwrap();
                        fs::remove_dir_all(path.parent().unwrap()).unwrap();
                        cut(&format!("Preview ({} ops):\n{shown}\n\nPass apply:true to create them.", ops.len()))
                    }
                };
                Value::text(said)
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
    }
}

#[test]
fn runs_and_the_editor_link() {
    let dir = temp("runs");
    let mut seen = Vec::new();
    let mut exec = |_: &str, args: &[String], timeout: u64| {
        seen.push((args.join(" "), timeout));
        Ran { code: 0, out: "ok".into(), timed_out: false }
    };
    assert!(create_godot_project("g", &dir.join("new"), "N", &mut exec).unwrap().ok);
    assert!(create_godot_project("g", &dir.join("new"), "N", &mut exec).is_err());
    let project = dir.join("new");
    assert!(run_godot_script("g", &project, "res://a.gd", true, &mut exec).unwrap().ok);
    assert!(run_godot_script("g", &project, "res://../a.gd", false, &mut exec).is_err());
    assert!(run_godot_tests("g", &project, "res://t.gd", &mut exec).is_ok());
    let out = dir.join("shot.png");
    fs::write(dir.join("shot00000000.png"), "p").unwrap();
    let (frame, _) = capture_godot_frame("g", &project, "res://a.tscn", out.to_str().unwrap(), &mut exec).unwrap();
    assert_eq!(frame, Some(dir.join("shot00000000.png")));
    assert!(seen[1].0.contains("--check-only -s res://a.gd") && seen[1].1 == 60_000 && seen[2].1 == 120_000);

    connect_project(&project, &[("plugin.cfg", "x")]).unwrap();
    assert!(fs::read_to_string(project.join("project.godot")).unwrap().contains("kesher_bridge/plugin.cfg"));
    assert!(!has_bridge_addon(&project));
    fs::write(dir.join("Godot_v4.2-stable_win64.exe"), "").unwrap();
    fs::write(dir.join("Godot_v4.10-stable_mono_win64.exe"), "").unwrap();
    let found = find_godot(std::slice::from_ref(&dir));
    assert_eq!(found.iter().map(|e| (e.version.as_str(), e.csharp)).collect::<Vec<_>>(), [("4.10", true), ("4.2", false)]);
    fs::remove_dir_all(&dir).unwrap();

    let hello = editor_message(r#"{"event":"hello","project":"P","engine":"4.3","bridge":"0.1.4","pid":7,"csharp":true}"#, "T");
    assert!(matches!(hello, Some(Incoming::Hello(e)) if e.get("pid") == Some(&Value::number(7.0))));
    let answer = editor_message(r#"{"id":"a","ok":false}"#, "T");
    assert_eq!(answer, Some(Incoming::Answer { id: "a".into(), result: Err("The Godot editor could not do that.".into()) }));
    assert_eq!(editor_command("a", "get", &obj(vec![("path", Value::text("p"))])), r#"{"id":"a","cmd":"get","path":"p"}"#);
    assert!(validation_passed(0, "SCENE_VALID") && !validation_passed(1, "VALID"));
    assert_eq!(validate_scene_args("p", "a\\b.tscn").last().unwrap(), "res://a/b.tscn");
    assert_eq!(validate_script_args("p", "code").last().unwrap(), "code");
}
