//! `gemini_batch_tool` answers as the TypeScript does (packages/core/src/gemini-batch-tool.identity.test.ts writes the fixture).

mod golden;

use kesher_core::gemini_batch_tool::*;
use kesher_core::json::Value;

const FIXTURE: &str = include_str!("fixtures/gemini_batch_tool.jsonl");

/// The tool as the fixture holds it, with the result of its run.
fn wrapped(tool: Value, result: Value) -> Value {
    let Value::Obj(mut members) = tool else { panic!("a tool is an object") };
    members.push(("result".to_string(), result));
    Value::Obj(members)
}

#[test]
fn every_case_matches_the_typescript() {
    let mut seen = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("JSON");
        let name = case.get("fn").and_then(Value::as_str).expect("fn");
        let input = case.get("in");
        let want = case.get("out").expect("out");
        let got = match name {
            "kind" => Value::text(GEMINI_BATCH_KIND),
            "geminiBatchText" => Value::text(gemini_batch_text(input.expect("in"))),
            "geminiBatchTools" => match input.expect("in") {
                Value::Null => wrapped(gemini_batch_tool(), gemini_batch_run(None, 1764878400000.0)),
                list => wrapped(gemini_batch_tool(), gemini_batch_run(Some(list), 1764878400000.0)),
            },
            "geminiCodeTools" => wrapped(gemini_code_tool(), gemini_code_run(input.expect("in"))),
            other => panic!("unknown function {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        seen += 1;
    }
    assert!(seen >= 10, "the fixture has cases");
}

#[test]
fn category_names_in_both_languages() {
    assert_eq!(batch_category_name("rev", true), "הוחזר עם הערה");
    assert_eq!(batch_category_name("0a", true), "אוטונומיה");
    assert_eq!(batch_category_name("0a", false), "autonomy");
    assert_eq!(batch_category_name("", true), "ללא קטגוריה");
}
