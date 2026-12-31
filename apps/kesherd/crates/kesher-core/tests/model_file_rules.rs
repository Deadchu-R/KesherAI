//! MD2.7 (MD-05): the model files' checks and delete give what the TypeScript gave: the `files` and `processor`
//! cases of `llama-routes.jsonl`.

use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::json::Value;
use kesher_core::model_file_rules::*;
use kesher_core::model_files::{delete, parse_delete};

fn case(part: &str, why: &str) -> Value {
    let line = include_str!("fixtures/llama-routes.jsonl").lines().map(|l| Value::parse(l).expect("JSON")).find(|l| l.get("part").and_then(Value::as_str) == Some(part)).expect("part");
    let Some(Value::Arr(cases)) = line.get("cases") else { panic!("cases") };
    cases.iter().find(|c| c.get("why").and_then(Value::as_str) == Some(why)).expect("case").clone()
}

fn refusal(why: &str) -> String {
    case("files", why).get("answer").and_then(|a| a.get("error")).and_then(Value::as_str).expect("error").to_string()
}

fn write(path: &Path, size: usize) {
    fs::create_dir_all(path.parent().expect("parent")).expect("folder");
    fs::write(path, vec![0; size]).expect("file");
}

fn fresh(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("model-files-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(dir.join("data/models")).expect("folder");
    dir
}

#[test]
fn delete_as_recorded() {
    let root = fresh("delete");
    let models = root.join("data/models");
    let at = |p: &Path| p.to_string_lossy().into_owned();
    let split = models.join("chat/example/split");
    let first = split.join("example-split-Q4-00001-of-00002.gguf");
    let second = split.join("example-split-Q4-00002-of-00002.gguf");
    write(&first, 10);
    write(&second, 16);
    let other = root.join("other-app/example-other-Q4.gguf");
    write(&other, 3);

    assert_eq!(refusal("delete: another app's model"), NOT_OURS_DELETE);
    assert_eq!(refusal("delete: no such file"), NO_SUCH_FILE);
    assert_eq!(refusal("delete: a part is loaded"), LOADED);
    assert_eq!(delete_check(&models, &at(&other), None), Err((400, NOT_OURS_DELETE)));
    let climbed = format!("{}/../../other-app/example-other-Q4.gguf", at(&models));
    assert_eq!(delete_check(&models, &climbed, None), Err((400, NOT_OURS_DELETE)));
    assert_eq!(delete_check(&models, &at(&models), None), Err((400, NOT_OURS_DELETE)));
    assert_eq!(delete_check(&models, &at(&models.join("chat/none.gguf")), None), Err((404, NO_SUCH_FILE)));
    assert_eq!(delete_check(&models, &at(&first), Some(&second)), Err((409, LOADED)));
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(root.join("other-app"), models.join("way-out")).expect("link");
        assert_eq!(delete_check(&models, &at(&models.join("way-out/example-other-Q4.gguf")), None), Err((400, NOT_OURS_DELETE)));
        assert_eq!(allowed_model(&at(&models.join("way-out/example-other-Q4.gguf")), &models, &[]), None);
        fs::remove_file(models.join("way-out")).expect("unlink");
    }
    assert!(other.is_file());

    assert_eq!(delete_check(&models, &at(&first), None), Ok(first.clone()));
    let body = Value::Obj(vec![("path".into(), Value::text(at(&first).as_str()))]);
    let job = parse_delete(&body, Some(&root.join("data"))).expect("a model");
    let freed = delete(&job).expect("deleted").write().replace('{', "{\"ok\":true,");
    assert_eq!(freed, case("files", "delete a split model").get("answer").expect("answer").write());
    assert!(!models.join("chat").exists() && models.is_dir());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn vision_and_allowed_paths() {
    let root = fresh("vision");
    let models = root.join("data/models");
    let other = root.join("other-app");
    let small = models.join("chat/example/small/example-7b-Q4_K_M.gguf");
    write(&small, 1);
    let at = |p: &Path| p.to_string_lossy().into_owned();

    assert_eq!(vision_for(&models, &at(&other.join("example-other-Q4.gguf"))), Err(NOT_OURS_VISION));
    assert_eq!(refusal("vision: not ours"), NOT_OURS_VISION);
    assert_eq!(refusal("vision: nothing to download"), NO_VISION_FILE);
    let v = vision_for(&models, &at(&small)).expect("ours");
    assert_eq!((v.has, v.repo.as_deref()), (false, Some("example/small")));
    write(&small.with_file_name("mmproj-F16.gguf"), 1);
    assert!(vision_for(&models, &at(&small)).expect("ours").has);
    assert_eq!(vision_offer(&[("mmproj-BF16.gguf", 1), ("a.gguf", 1), ("mmproj-F16.gguf", 9)]), Some(("mmproj-F16.gguf", 9)));

    assert_eq!(refusal("move, from another device"), MOVE_ONLY_HERE);
    assert_eq!(refusal("scan, from another device"), SCAN_ONLY_HERE);

    // `processor`: the cases refused for a path outside every models folder.
    assert_eq!(allowed_model(&at(&root.join("x.gguf")), &models, &[&other]), None);
    assert_eq!(allowed_model(&at(&small), &models, &[]), Some(small.clone()));
    assert!(allowed_model(&at(&other.join("b.gguf")), &models, &[&other]).is_some());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn a_split_model_is_one_row() {
    let row = |name: &str, size| ModelRow { path: format!("/m/{name}"), name: name.into(), size, parts: None };
    let rows = join_split_models(vec![row("a-00002-of-00002.gguf", 2), row("b.gguf", 1), row("a-00001-of-00002.gguf", 3)]);
    assert_eq!(rows, vec![ModelRow { path: "/m/a-00001-of-00002.gguf".into(), name: "a.gguf".into(), size: 5, parts: Some((2, 2)) }, row("b.gguf", 1)]);
}
