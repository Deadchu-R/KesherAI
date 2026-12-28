//! DH4.2: the hub's diagnostics give what the TypeScript gives (tools/identity/fixtures/hub-diag.ts writes the fixture;
//! made-up data only).

mod golden;

use kesher_core::hub_diag as h;
use kesher_core::json::Value;

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

#[test]
fn the_hub_diagnostics_match_the_typescript() {
    let folder = std::env::temp_dir().join(format!("kesher-hub-diag-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    let (mut sequences, mut checked) = (0, 0);
    for (line, case) in golden::cases("hub-diag") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "parse" => h::parse_hub_diag(input).map_or(Value::Null, |s| {
                object(vec![("now", Value::Str(s.now)), ("startedAt", Value::Str(s.started_at)), ("total", Value::number(s.total)), ("entries", Value::Arr(s.entries))])
            }),
            "line" => h::newest_diag_line(list(input)).map_or(Value::Null, Value::Str),
            "merge" => h::merge_diag_entries(list(&list(input)[0]), list(&list(input)[1])).map_or(Value::Null, Value::Arr),
            "save" => {
                sequences += 1;
                let logs = folder.join(format!("s{sequences}")).join("logs");
                let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
                let steps = list(input).iter().map(|s| {
                    if let Some(before) = text(s, "before") {
                        std::fs::create_dir_all(&logs).unwrap();
                        std::fs::write(logs.join("hub-diag.json"), before).unwrap();
                    }
                    let entries = list(s.get("entries").expect("entries")).to_vec();
                    let snap = h::Snapshot { now: "hub now".into(), started_at: "2026-11-22T10:00:00.000Z".into(), total: entries.len() as f64, entries };
                    let said = h::save_hub_diag(&logs, &snap, &text(s, "reason").unwrap(), s.get("now").and_then(Value::as_f64).unwrap());
                    let read = |name: &str| std::fs::read_to_string(logs.join(name)).ok().map_or(Value::Null, Value::Str);
                    object(vec![("line", said.map_or(Value::Null, Value::Str)), ("file", read("hub-diag.json")), ("log", read("main.log"))])
                });
                Value::Arr(steps.collect())
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 25, "{checked}");
    let _ = std::fs::remove_dir_all(&folder);
}
