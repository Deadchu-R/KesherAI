//! MD3.3: the image model list and requirements give what the TypeScript gives: the `list` and `requirements` lines of
//! `sdcpp.jsonl` (tools/identity/fixtures/sdcpp.ts). Made-up files in a temporary folder.

mod golden;

use std::fs;
use std::path::Path;

use kesher_core::engines::sdcpp::family_for;
use kesher_core::engines::sdcpp_models::*;
use kesher_core::json::Value;

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// NTFS gives a lengthened file real disk space unless it is marked sparse first.
fn mark_sparse(path: &Path) {
    if cfg!(windows) {
        let status = std::process::Command::new("fsutil").args(["sparse", "setflag"]).arg(path).status().expect("fsutil");
        assert!(status.success(), "not made sparse: {path:?}");
    }
}

/// Makes the case's files; a size makes a sparse file that long.
fn put(root: &Path, case: &Value) {
    for f in items(case.get("files")) {
        let path = root.join(text(f, "file"));
        fs::create_dir_all(path.parent().expect("a folder")).expect("folders");
        fs::write(&path, "made-up").expect("a file");
        if let Some(size) = f.get("size").and_then(Value::as_f64) {
            mark_sparse(&path);
            fs::File::options().write(true).open(&path).and_then(|file| file.set_len(size as u64)).expect("a size");
        }
    }
}

#[test]
fn the_list_and_the_requirements_are_those_of_the_typescript() {
    let mut checked = 0;
    for (_, line) in golden::cases("sdcpp") {
        let part = text(&line, "part");
        if part != "list" && part != "requirements" {
            continue;
        }
        let root = std::env::temp_dir().join(format!("kesher-sdcpp-{part}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (models_dir, engine_dir) = (root.join("models"), root.join("engines/sdcpp"));
        let shown = |v: Value| v.write().replace(&root.to_string_lossy().replace('\\', "/"), "ROOT");
        for case in items(line.get("cases")) {
            put(&root, case);
            let why = text(case, "why");
            let want = || case.get("result").expect("result").write();
            if part == "requirements" {
                let file = why.strip_prefix("nothing yet: ").unwrap_or(match why {
                    "the engine, in any case of its name" => "example.safetensors",
                    _ => "flux1-schnell-Q4_0.gguf",
                });
                let Value::Obj(mut got) = requirements(&engine_dir, &models_dir, file, "linux") else { panic!("an object") };
                got.push(("ready".into(), Value::Bool(ready(&engine_dir, &models_dir, file, "linux"))));
                assert_eq!(shown(Value::Obj(got)), want(), "{why}");
            } else if why == "as the provider lists them" {
                let mut got = list_models(&models_dir, "linux");
                got.sort_by_key(|m| text(m, "id").to_lowercase());
                assert_eq!(shown(Value::Arr(got)), want(), "{why}");
            } else if why == "a model that is gone" {
                assert_eq!(path_of(&models_dir, "acme/gone.safetensors").expect_err(why), text(case, "error"));
            } else if why == "an MLX model is refused" {
                assert_eq!(mlx_refusal("acme/example-mlx.safetensors").expect(why), text(case, "error"));
            } else {
                let mut all = models(&models_dir);
                all.sort_by_key(|m| m.rel.to_lowercase());
                let value = |m: Model| Value::Obj(vec![("path".into(), Value::text(m.path.to_string_lossy().replace('\\', "/"))), ("rel".into(), Value::text(m.rel)), ("size".into(), Value::number(m.size as f64))]);
                assert_eq!(shown(Value::Arr(all.into_iter().map(value).collect())), want(), "{why}");
            }
            checked += 1;
        }
        let _ = fs::remove_dir_all(&root);
    }
    assert_eq!(checked, 12);
}

#[test]
fn the_companions_are_those_of_the_family() {
    for file in ["wan2.1.gguf", "qwen-image.gguf", "flux.gguf", "example.safetensors"] {
        let family = family_for(file);
        let paths: Vec<_> = companions(family.id).iter().map(|c| c.1).collect();
        assert_eq!(paths, family.companions.iter().map(|c| c.1).collect::<Vec<_>>(), "{file}");
    }
}
