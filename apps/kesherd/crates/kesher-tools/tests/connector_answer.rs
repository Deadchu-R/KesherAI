//! `parse_connector_answer` replays what `packages/core/src/connector-answer.identity.test.ts` recorded.

use kesher_base::json::Value;
use kesher_tools::connector_answer::parse_connector_answer;

#[test]
fn an_answer_is_cleaned_as_in_the_typescript() {
    let lines = include_str!("../../kesher-core/tests/fixtures/connector_answer.jsonl");
    for line in lines.lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a case");
        let out = parse_connector_answer(case.get("input").expect("input")).unwrap_or(Value::Null);
        assert_eq!(out.write(), case.get("out").expect("out").write(), "{line}");
    }
}
