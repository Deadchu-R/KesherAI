//! R118: `ffmpeg_input` answers as the TypeScript does (packages/core/src/ffmpeg-input.identity.test.ts).

mod golden;

use kesher_core::ffmpeg_input::{ff_input, FF_PROTOCOLS};
use kesher_core::json::Value;

fn strings(v: &Value) -> Vec<String> {
    match v {
        Value::Arr(items) => items.iter().map(|i| i.as_str().expect("a string").to_string()).collect(),
        _ => Vec::new(),
    }
}

#[test]
fn matches_the_fixture() {
    let text = include_str!("fixtures/ffmpeg_input.jsonl");
    assert_eq!(text.lines().count(), golden::cases("ffmpeg_input").len());
    for (line, case) in golden::cases("ffmpeg_input") {
        let out = case.get("out").expect("out");
        match case.get("fn").and_then(Value::as_str) {
            Some("FF_PROTOCOLS") => assert_eq!(out.as_str(), Some(FF_PROTOCOLS), "{line}"),
            Some("ffInput") => {
                let before = strings(case.get("before").unwrap_or(&Value::Null));
                let before: Vec<&str> = before.iter().map(String::as_str).collect();
                let file = case.get("file").and_then(Value::as_str).expect("file");
                assert_eq!(ff_input(file, &before), strings(out), "{line}");
            }
            other => panic!("unknown fn {other:?}"),
        }
    }
}
