//! Replays `tests/fixtures/journal-capture-step.json`, recorded from the TypeScript by its `.gen.mjs`.

use kesher_base::json::Value;
use kesher_core::journal_capture_step::{capture_step, frame_name, CaptureStep};

fn arr<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("{key} is not a list"),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).expect("text")
}

#[test]
fn same_as_the_typescript() {
    let all = Value::parse(include_str!("fixtures/journal-capture-step.json")).expect("fixture");
    for case in arr(&all, "cases") {
        let exclude: Vec<&str> = arr(case, "exclude")
            .iter()
            .filter_map(Value::as_str)
            .collect();
        let cap = case.get("cap").expect("cap");
        let got = capture_step(cap, "101010.jpg", &exclude, text(case, "last"));
        let out = case.get("out").expect("out");
        let member = |k: &str| out.get(k).expect("member").clone();
        let want = CaptureStep {
            line: member("line"),
            remove_frame: member("removeFrame") == Value::Bool(true),
            last_hash: text(out, "lastHash").to_string(),
            last: member("last"),
            read_text: member("readText") == Value::Bool(true),
        };
        assert_eq!(got, want, "{cap:?}");
    }
    for case in arr(&all, "frames") {
        let taken: Vec<&str> = arr(case, "taken")
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert_eq!(frame_name("101010", &taken), text(case, "name"));
    }
}
