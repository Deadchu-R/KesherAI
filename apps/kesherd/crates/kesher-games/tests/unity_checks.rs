//! K140: the Unity checks answer as the TypeScript does on made-up projects (tools/identity/fixtures/unity-checks.ts
//! writes the fixture).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::fs;

use kesher_games::unity_checks::*;
use kesher_core::json::{Value, Wire};

/// The same members in any order.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Obj(x), Value::Obj(y)) => x.len() == y.len() && x.iter().all(|(k, v)| b.get(k).is_some_and(|w| same(v, w))),
        (Value::Arr(x), Value::Arr(y)) => x.len() == y.len() && x.iter().zip(y).all(|(v, w)| same(v, w)),
        _ => a == b,
    }
}

fn said<T: Wire>(result: Result<T, String>, describe: fn(&T) -> String) -> Value {
    match result {
        Ok(r) => Value::Arr(vec![r.to_value(), Value::Str(describe(&r))]),
        Err(e) => Value::Obj(vec![("error".to_string(), Value::Str(e))]),
    }
}

fn project(files: &Value, n: usize) -> Value {
    let root = std::env::temp_dir().join(format!("kesher-unity-{}-{n}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let Value::Obj(files) = files else { panic!("files") };
    for (path, text) in files {
        let file = root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text.as_str().unwrap()).unwrap();
    }
    let out = Value::Arr(vec![
        said(check_unity_project(&root).map_err(|e| e.to_string()), describe_unity_check),
        said(check_meta_files(&root), describe_meta_check),
        said(check_build_scenes(&root), describe_build_scenes),
    ]);
    fs::remove_dir_all(&root).unwrap();
    out
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (n, (line, case)) in golden::cases("unity-checks").into_iter().enumerate() {
        let i = case.get("in").expect("in");
        let text = |k: &str| i.get(k).and_then(Value::as_str).expect("text");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "metaGuid" => meta_guid(text("text")).map_or(Value::Null, Value::Str),
            "builtin" => Value::Bool(is_builtin_guid(text("guid"))),
            "guidRefs" => Value::Arr(guid_refs(text("text")).into_iter().map(|(guid, kind, count)| Value::Obj(vec![("guid".into(), Value::Str(guid)), ("kind".into(), Value::text(kind)), ("count".into(), Value::number(count as f64))])).collect()),
            "buildScenes" => parse_build_scenes(text("text")).to_value(),
            "project" => project(i.get("files").expect("files"), n),
            other => panic!("unknown function {other}"),
        };
        if !same(&got, case.get("out").expect("out")) {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(4).cloned().collect::<Vec<_>>().join("\n"));
}
