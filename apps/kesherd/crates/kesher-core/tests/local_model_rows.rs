//! `local_model_rows` against the golden fixture the TypeScript writes
//! (packages/core/src/local-model-rows.identity.test.ts). Made-up data only.

mod golden;
mod hardware_json;

use kesher_core::json::Value;
use kesher_core::local_model_rows::{local_model_rows, FolderModel, OwnModel};

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("{key} is not a list"),
    }
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).expect("a text").to_string()
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn size(v: &Value) -> u64 {
    number(v, "size").expect("a size") as u64
}

fn measured(v: &Value) -> Option<(f64, f64)> {
    v.get("measured").map(|m| (number(m, "tps").expect("tps"), number(m, "n").expect("n")))
}

#[test]
fn the_rows_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("local_model_rows") {
        let input = case.get("in").expect("in");
        let own: Vec<OwnModel> = list(input, "own")
            .iter()
            .map(|m| OwnModel { path: text(m, "path"), name: text(m, "name"), size: size(m), active_fraction: number(m, "activeFraction"), measured: measured(m) })
            .collect();
        let found: Vec<FolderModel> = list(input, "found")
            .iter()
            .map(|m| FolderModel {
                path: text(m, "path"),
                name: text(m, "name"),
                size: size(m),
                source: text(m, "source"),
                gguf: text(m, "format") == "gguf",
                active_fraction: number(m, "activeFraction"),
                measured: measured(m),
            })
            .collect();
        let got = local_model_rows(&own, &found, &hardware_json::hardware(input.get("hw").expect("hw")));
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked >= 16, "{checked}");
}
