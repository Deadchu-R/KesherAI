//! lead_status_tool.rs against the TypeScript (packages/core/src/lead-status-tool.identity.test.ts writes the fixture).

use kesher_core::json::Value;
use kesher_core::lead_status_tool::*;

const FIXTURE: &str = include_str!("fixtures/lead_status_tool.jsonl");

#[test]
fn same_as_typescript() {
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("a case");
        let tasks = match case.get("tasks") {
            Some(Value::Arr(a)) => Ok(a.clone()),
            _ => Err("no".to_string()),
        };
        let approvals = case.get("approvals").and_then(Value::as_f64).ok_or_else(|| "no".to_string());
        let got = run_lead_status(tasks, approvals, case.get("now").and_then(Value::as_f64).unwrap());
        assert_eq!(got.write(), case.get("value").unwrap().write(), "{line}");
        let spec = case.get("spec").unwrap();
        assert_eq!(spec.get("name").and_then(Value::as_str), Some(NAME));
        assert_eq!(spec.get("description").and_then(Value::as_str), Some(DESCRIPTION));
        assert_eq!(spec.get("inputSchema").unwrap().write(), INPUT_SCHEMA);
    }
}
