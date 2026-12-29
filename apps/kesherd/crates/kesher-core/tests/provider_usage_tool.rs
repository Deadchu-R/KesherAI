//! provider_usage_tool.rs against what the TypeScript does (packages/core/src/provider-usage-tool.identity.test.ts).

use kesher_core::json::Value;
use kesher_core::provider_usage_tool::*;

fn lines() -> Vec<Value> {
    include_str!("fixtures/provider_usage_tool.jsonl").lines().map(|l| Value::parse(l).expect("JSON")).collect()
}

fn n(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap()
}

fn sides(v: &Value) -> Sides {
    Sides { provider: n(v, "provider"), ours: n(v, "ours"), model: n(v, "model") }
}

fn summary(v: &Value) -> FailureSummary {
    let Some(Value::Arr(list)) = v.get("byExecutor") else { panic!("byExecutor") };
    FailureSummary {
        days: n(v, "days"),
        total: n(v, "total"),
        by_side: sides(v.get("bySide").unwrap()),
        by_executor: list
            .iter()
            .map(|e| ExecutorCount { executor: e.get("executor").and_then(Value::as_str).unwrap().to_string(), total: n(e, "total"), by_side: sides(e.get("bySide").unwrap()) })
            .collect(),
    }
}

#[test]
fn same_as_typescript() {
    let all = lines();
    assert!(all.len() > 8);
    for case in &all {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "usageNote" => Value::text(USAGE_NOTE),
            "failuresLine" => Value::text(failures_line(&summary(input))),
            "spec" => {
                let spec = out.get("spec").unwrap();
                assert_eq!(out.get("risk").and_then(Value::as_str), Some("read"));
                assert_eq!(spec.get("name").and_then(Value::as_str), Some(TOOL_NAME));
                assert_eq!(spec.get("description").and_then(Value::as_str), Some(TOOL_DESCRIPTION));
                assert_eq!(spec.get("inputSchema").unwrap().write(), r#"{"type":"object","properties":{}}"#);
                continue;
            }
            "run" => {
                let failures = input.get("failures").map(summary);
                Value::text(usage_text(input.get("quotasText").and_then(Value::as_str).unwrap(), failures.as_ref()))
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), out.write());
    }
}

#[test]
fn empty_quotas_text_falls_back() {
    assert_eq!(usage_text("", None), "No provider is known yet.");
}
