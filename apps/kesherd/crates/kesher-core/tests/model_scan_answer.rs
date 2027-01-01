//! `model_scan_answer` against the golden fixture the TypeScript writes
//! (packages/core/src/model-scan-answer.identity.test.ts). Made-up data only.

mod golden;
mod hardware_json;

use std::path::Path;

use kesher_core::json::Value;
use kesher_core::model_scan_answer::scan_answer;

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("{key} is not a list"),
    }
}

#[test]
fn the_answer_matches_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("model_scan_answer") {
        let input = case.get("in").expect("in");
        let added: Vec<&Path> = list(input, "added").iter().map(|f| Path::new(f.as_str().expect("a folder"))).collect();
        let hardware = hardware_json::hardware(input.get("hw").expect("hw"));
        let got = scan_answer(true, list(input, "results"), &added, &hardware).expect("a local call");
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        assert_eq!(scan_answer(false, list(input, "results"), &added, &hardware), Err((403, "Scanning runs only on this computer.")));
        checked += 1;
    }
    assert!(checked >= 10, "{checked}");
}
