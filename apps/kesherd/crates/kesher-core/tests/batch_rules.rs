//! R335: the batch rules and endings answer as the TypeScript does
//! (`packages/core/src/batch-rules.identity.test.ts` writes `fixtures/batch_rules.jsonl`).
//! The fixture's `fn` names the function, `input` its items (or `null` for the rules), and `output` the text.

use kesher_core::batch_rules;
use kesher_core::json::Value;

fn ids(input: &Value) -> Vec<&str> {
    match input {
        Value::Arr(items) => items
            .iter()
            .filter_map(|item| item.get("id").and_then(Value::as_str))
            .collect(),
        _ => Vec::new(),
    }
}

#[test]
fn the_batch_rules_and_endings_match_the_fixture() {
    for line in include_str!("fixtures/batch_rules.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let name = case.get("name").and_then(Value::as_str).unwrap_or("");
        let fn_name = case.get("fn").and_then(Value::as_str).unwrap_or("");
        let input = case.get("input").unwrap_or(&Value::Null);
        let expected = case.get("output").and_then(Value::as_str).unwrap_or("");
        let actual = match fn_name {
            "designRules" => batch_rules::design_rules(),
            "codeRules" => batch_rules::code_rules(),
            "designBatchEnding" => batch_rules::design_batch_ending(&ids(input)),
            "codeBatchEnding" => batch_rules::code_batch_ending(&ids(input)),
            other => panic!("unknown fn {other} in {name}"),
        };
        assert_eq!(actual, expected, "{name}");
    }
}
