//! KS1.2: the kept defaults and the safe JSON files give what the TypeScript gives
//! (tools/identity/fixtures/config-keep.ts writes the fixture; made-up data only).

mod golden;

use kesher_core::config_keep as c;
use kesher_core::json::Value;

fn entry(v: &Value) -> c::KeptDefault {
    let Some(Value::Arr(path)) = v.get("path") else { panic!("a path") };
    c::KeptDefault {
        since: v.get("since").and_then(Value::as_f64).expect("since"),
        path: path.iter().map(|p| p.as_str().expect("a key").to_string()).collect(),
        before: v.get("before").expect("before").clone(),
    }
}

#[test]
fn the_kept_values_and_state_files_match_the_typescript() {
    let folder = std::env::temp_dir().join(format!("kesher-config-keep-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    let file = folder.join("state.json");
    let fallback = || Value::Obj(vec![("fallback".into(), Value::Bool(true))]);
    let mut checked = 0;
    for (line, case) in golden::cases("config-keep") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "table" => Value::Arr(
                c::kept_defaults()
                    .into_iter()
                    .map(|e| {
                        Value::Obj(vec![
                            ("since".into(), Value::number(e.since)),
                            ("path".into(), Value::Arr(e.path.into_iter().map(Value::text).collect())),
                            ("before".into(), e.before),
                        ])
                    })
                    .collect(),
            ),
            "keep" => {
                let table = match input.get("table").expect("a table") {
                    Value::Arr(entries) => entries.iter().map(entry).collect(),
                    name if name.as_str() == Some("kept") => c::kept_defaults(),
                    _ => Vec::new(),
                };
                let mut stored = c::parse_as_javascript(input.get("text").and_then(Value::as_str).unwrap()).unwrap();
                let changed = c::keep_installed_values(&mut stored, input.get("installed") == Some(&Value::Bool(true)), &table);
                Value::Obj(vec![("changed".into(), Value::Bool(changed)), ("file".into(), Value::text(stored.write()))])
            }
            "read" => {
                match input.as_str() {
                    Some(text) => std::fs::write(&file, text).unwrap(),
                    None => std::fs::remove_file(&file).unwrap(),
                }
                c::read_json_or(&file, fallback(), c::is_record)
            }
            "write" => {
                c::write_json_atomic(&file, input).unwrap();
                Value::Obj(vec![("file".into(), Value::text(std::fs::read_to_string(&file).unwrap())), ("record".into(), Value::Bool(c::is_record(input)))])
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 80, "{checked}");
    assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1, "no temporary file stays");
    let _ = std::fs::remove_dir_all(&folder);
}
