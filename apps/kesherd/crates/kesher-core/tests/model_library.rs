//! MD2.7 (MD-05): the folder change and the phone's list give what the TypeScript gave: the `files` cases of
//! `llama-routes.jsonl`.

use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::engines::gguf::ModelFolder;
use kesher_core::json::Value;
use kesher_core::model_library::*;

fn case(why: &str) -> Value {
    let line = include_str!("fixtures/llama-routes.jsonl").lines().map(|l| Value::parse(l).expect("JSON")).find(|l| l.get("part").and_then(Value::as_str) == Some("files")).expect("part");
    let Some(Value::Arr(cases)) = line.get("cases") else { panic!("cases") };
    cases.iter().find(|c| c.get("why").and_then(Value::as_str) == Some(why)).expect("case").clone()
}

fn fresh(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("model-library-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(dir.join("data/models")).expect("folder");
    dir
}

/// A path as a JSON text holds it.
fn inside(path: &Path) -> String {
    Value::text(path.to_string_lossy().as_ref()).write().trim_matches('"').to_string()
}

/// A value's JSON with the test's folder written as the recording writes it, on any system.
fn shown(root: &Path, v: &Value) -> String {
    v.write().replace(&inside(root), "ROOT").replace("\\\\", "/")
}

fn body(root: &Path, case: &Value) -> Value {
    Value::parse(&case.get("body").expect("body").write().replace("ROOT", &inside(root))).expect("body")
}

#[test]
fn the_folders_change_as_recorded() {
    let root = fresh("folders");
    let data = root.join("data");
    fs::write(data.join("models/a.gguf"), b"x").expect("file");
    let start = ModelDirs { models_dir: data.join("models"), chosen: None, folders: Vec::new() };

    let other = ModelDirs { folders: vec![ModelFolder { folder: root.join("other-app"), source: "Example app".into() }], ..start.clone() };
    assert_eq!(shown(&root, &folders_answer(&data, &other)), case("the folders").get("answer").expect("answer").write());

    let none = case("a folder that is not there");
    let refused = change_folders(&data, &start, &body(&root, &none)).expect_err("refused");
    assert_eq!(Some(refused.replace(&*root.to_string_lossy(), "ROOT").as_str()), none.get("answer").and_then(|a| a.get("error")).and_then(Value::as_str));

    let new = case("a new download folder");
    let moved = change_folders(&data, &start, &body(&root, &new)).expect("changed");
    assert_eq!(shown(&root, &folders_answer(&data, &moved)), new.get("answer").expect("answer").write());

    let back = case("back to the usual folder");
    let again = change_folders(&data, &moved, &body(&root, &back)).expect("changed");
    assert_eq!(shown(&root, &folders_answer(&data, &again)), back.get("answer").expect("answer").write());
    assert_eq!(again.chosen, None);
    assert_eq!(case("folders, from another device").get("answer").and_then(|a| a.get("error")).and_then(Value::as_str), Some(ONLY_HERE));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn the_phone_gets_the_recorded_list_and_parts() {
    let root = fresh("phone");
    let models = root.join("data/models");
    let file = |name: &str, size: u64| {
        let path = models.join(name);
        fs::create_dir_all(path.parent().expect("folder")).expect("folder");
        fs::File::create(&path).and_then(|f| f.set_len(size)).expect("file");
        path
    };
    let size = 60 * 1024 * 1024;
    let files = [file("chat/example-7b-Q4_K_M.gguf", size), file("chat/mmproj-example.gguf", size), file("image/example.gguf", size), file("chat/small.gguf", 10), file("chat/notes.txt", size)];
    let listed = phone_models(&models, &files);
    let answer = case("models for the phone");
    let Some(Value::Arr(expected)) = answer.get("answer") else { panic!("answer") };
    assert_eq!(listed.len(), expected.len());
    assert_eq!(Some(listed[0].name.as_str()), expected[0].get("name").and_then(Value::as_str));
    assert_eq!(Some(listed[0].size as f64), expected[0].get("size").and_then(Value::as_f64));
    for (why, range) in [("a part of a model", "bytes=0-999".to_string()), ("past the end", format!("bytes={size}-"))] {
        let recorded = case(why);
        let part = phone_part(&listed[0], Some(&range));
        assert_eq!(recorded.get("status").and_then(Value::as_f64), Some(f64::from(part.status)), "{why}");
        for name in ["content-range", "content-disposition", "etag"] {
            let wanted = recorded.get("headers").and_then(|h| h.get(name)).and_then(Value::as_str).map(|v| v.replace("<id>", &listed[0].id));
            assert_eq!(part.headers.iter().find(|h| h.0 == name).map(|h| h.1.clone()), wanted, "{why} {name}");
        }
    }
    let _ = fs::remove_dir_all(&root);
}
