//! R207 against the TypeScript's answers (packages/core/src/cloud-folders.identity.test.ts writes
//! `fixtures/cloud_folders.jsonl`). Made-up folders only.

use std::path::{Path, PathBuf};

use kesher_core::cloud_folders::{cloud_folders, DepStore};
use kesher_core::json::Value;

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn under(base: &Path, rel: &str) -> PathBuf {
    rel.split('/').filter(|p| !p.is_empty()).fold(base.to_path_buf(), |p, part| p.join(part))
}

fn slash(path: &Path, base: &Path) -> Value {
    Value::Str(path.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/"))
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap()
}

#[test]
fn the_same_as_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-cloud-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let mut seen = 0;
    for line in include_str!("fixtures/cloud_folders.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        seen += 1;
        let (op, input) = (text(&case, "op"), case.get("in").unwrap());
        let base = root.join(seen.to_string());
        std::fs::create_dir_all(&base).unwrap();
        let got = match op {
            "cloud" => {
                let Some(Value::Obj(tree)) = input.get("tree") else { panic!("no tree") };
                for (name, _) in tree {
                    std::fs::create_dir_all(under(&base, name)).unwrap();
                }
                let env = |k: &str| {
                    let v = input.get("env").unwrap().get(k).and_then(Value::as_str)?;
                    Some(if v.is_empty() { String::new() } else { under(&base, v).to_string_lossy().into_owned() })
                };
                let found = cloud_folders(&env, &base.join("home"), false);
                Value::Arr(found.iter().map(|f| object(vec![("service", Value::text(f.service)), ("folder", slash(&f.folder, &base))])).collect())
            }
            _ => {
                let store = DepStore::new((op == "dep").then_some(base.as_path()));
                let pkg = if op == "dep" { text(input, "pkg") } else { "x" };
                if op == "dep" {
                    let folder = store.dep_folder(pkg).unwrap();
                    let inner = under(&folder, &format!("node_modules/{pkg}"));
                    std::fs::create_dir_all(&inner).unwrap();
                    if input.get("marker") == Some(&Value::Bool(true)) {
                        std::fs::write(folder.join(".kesher-dep.json"), "{}").unwrap();
                    }
                    if let Some(json) = input.get("text").and_then(Value::as_str) {
                        std::fs::write(inner.join("package.json"), json).unwrap();
                    }
                }
                let mut out = vec![
                    ("folder", store.dep_folder(pkg).map_or(Value::Null, |p| slash(&p, &base))),
                    ("installed", Value::Bool(store.installed_dep(pkg))),
                    ("entry", store.installed_entry(pkg).map_or(Value::Null, |p| slash(&p, &base))),
                ];
                if op == "none" {
                    out.push(("dir", store.dir().map_or(Value::Null, |_| Value::text("some"))));
                }
                object(out)
            }
        };
        assert_eq!(got.write(), case.get("out").unwrap().write(), "{line}");
    }
    assert!(seen > 30);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_name_cannot_leave_the_store() {
    let store = DepStore::new(Some(Path::new("/made-up")));
    assert!(store.dep_folder("../x").is_none());
    assert!(!store.installed_dep("a/../../x"));
    assert!(store.available_dep("x", true));
    assert!(!store.available_dep("x", false));
}
