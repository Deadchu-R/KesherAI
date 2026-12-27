//! The Unreal checks against their TypeScript (K144).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::fs;
use std::path::{Path, PathBuf};

use kesher_games::unreal_checks::*;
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

fn phones(v: Option<&Value>) -> Vec<Phone> {
    list(v)
        .iter()
        .map(|p| {
            let tier = match p.get("tier").and_then(Value::as_str) {
                Some("low") => Tier::Low,
                Some("mid") => Tier::Mid,
                _ => Tier::High,
            };
            let hz = p.get("screen").and_then(|s| s.get("hz")).and_then(Value::as_f64).unwrap();
            Phone { name: p.get("name").unwrap().as_str().unwrap().into(), tier, hz }
        })
        .collect()
}

/// `{ ok, value }` or `{ ok, error }`.
fn checked(result: Result<Value, String>) -> Value {
    match result {
        Ok(v) => obj(vec![("ok", Value::Bool(true)), ("value", v)]),
        Err(e) => obj(vec![("ok", Value::Bool(false)), ("error", Value::text(e))]),
    }
}

fn project(input: &Value, case: usize) -> Value {
    let root: PathBuf = std::env::temp_dir().join(format!("kesher-unreal-{}-{case}", std::process::id()));
    fs::create_dir_all(root.join("Config")).unwrap();
    let Some(Value::Obj(files)) = input.get("files") else { panic!("files") };
    for (path, text) in files {
        fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
        fs::write(root.join(path), text.as_str().unwrap()).unwrap();
    }
    let check = check_unreal_project(&root);
    let before = check_ue4_preflight(&root);
    let said = patch_ue4_preflight(&root).unwrap();
    let read = |p: &str| fs::read_to_string(root.join(p)).map_or(Value::Null, Value::text);
    let out = Value::Arr(vec![
        check.clone(),
        Value::text(describe_unreal_check(&check)),
        before.clone(),
        Value::text(describe_ue4_preflight(&before)),
        Value::text(said),
        read("P.uproject"),
        read("Config/DefaultEngine.ini"),
    ]);
    fs::remove_dir_all(&root).unwrap();
    out
}

#[test]
fn matches_typescript() {
    for (number, (line, case)) in golden::cases("unreal-checks").into_iter().enumerate() {
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = |k: &str| input.get(k).and_then(Value::as_str).unwrap();
        let max = || input.get("max").and_then(Value::as_f64).unwrap() as usize;
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "modules" => uproject_modules(text("text")).to_value(),
            "maps" => ini_map_paths(text("text")).to_value(),
            "project" => project(input, number),
            "ubt" => {
                let found = parse_ubt_diagnostics(text("log"), max());
                Value::Arr(vec![Value::Arr(found.iter().map(Diagnostic::to_value).collect()), format_ubt_diagnostics(&found).to_value()])
            }
            "short" => {
                let (lines, total) = short_errors(text("log"), max());
                obj(vec![("lines", lines.to_value()), ("total", Value::number(total as f64))])
            }
            "lint" => lint_unreal_source(text("rel"), text("content"), input.get("buildCs").and_then(Value::as_str)).to_value(),
            "params" => checked(check_niagara_params(input.get("params").unwrap()).map(Value::Arr)),
            "scalability" => checked(check_niagara_scalability(input.get("settings").unwrap())),
            "niagara" => Value::text(niagara_check(input.get("input").unwrap(), &phones(input.get("phones")))),
            "profile" => {
                let materials = input.get("materials").and_then(Vec::<String>::from_value).unwrap();
                let profile = profile_level(&list(input.get("actors")), &phones(input.get("phones")), &materials);
                Value::Arr(vec![profile.clone(), Value::text(profile_text("/Game/L", &profile))])
            }
            "package" => package_name_of(text("rel")).map_or(Value::Null, Value::text),
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
    }
}

#[test]
fn headers_are_cached_until_the_file_changes() {
    let mut cache = AssetCache::default();
    let mut reads = 0;
    let mut read = |_: &Path| {
        reads += 1;
        Some(AssetInfo { uses: vec!["/Game/A".into(), "/Script/x".into()], ..AssetInfo::default() })
    };
    let root = Path::new("p");
    let file = root.join("Content/B.uasset");
    let stamp = Stamp { mtime: 1.0, size: 2, cloud_only: false };
    assert_eq!(cache.info(&file, stamp, 0, &mut read).uses, ["/Game/A"]);
    cache.info(&file, stamp, 1, &mut read);
    cache.info(&file, Stamp { size: 3, ..stamp }, 2, &mut read);
    let paths = ["Content/B.uasset".to_string(), "Content/C.umap".to_string()];
    assert_eq!(cache.users_of(root, &paths, "/Game/A"), (vec![("Content/B.uasset".to_string(), false)], false));
    assert!(cache.info(&root.join("Content/C.umap"), Stamp { cloud_only: true, ..stamp }, 3, &mut read).cloud_only);
    assert_eq!(reads, 2);
}
