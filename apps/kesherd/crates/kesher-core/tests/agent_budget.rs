//! agent/budget.rs and agent/projection.rs against the TypeScript (tools/identity/fixtures/agent-budget.ts).

mod golden;

use std::collections::BTreeSet;

use kesher_core::agent::api::AgentMessage;
use kesher_core::agent::budget::*;
use kesher_core::agent::projection::*;
use kesher_core::json::{Value, Wire};

fn ids(v: Option<&Value>) -> BTreeSet<String> {
    match v {
        Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => BTreeSet::new(),
    }
}

fn strings(v: &[String]) -> Value {
    Value::Arr(v.iter().map(Value::text).collect())
}

fn messages(v: Vec<AgentMessage>) -> Value {
    v.to_value()
}

fn number(n: usize) -> Value {
    Value::number(n as f64)
}

#[test]
fn same_as_typescript() {
    let cases = golden::cases("agent-budget");
    let history = Vec::<AgentMessage>::from_value(cases[0].1.get("in").unwrap()).unwrap();
    for (line, case) in cases.iter().skip(1) {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let n = |key: &str| input.get(key).and_then(Value::as_f64).map(|n| n as usize);
        let text = |key: &str| input.get(key).and_then(Value::as_str);
        let pinned = ids(input.get("pinned"));
        let obj = |members: Vec<(&str, Value)>| Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "prune" => {
                let r = prune_tool_outputs(&history, n("keepTurns").unwrap(), &pinned);
                obj(vec![("messages", messages(r.messages)), ("prunedChars", number(r.pruned_chars)), ("ids", strings(&r.ids)), ("superseded", number(r.superseded))])
            }
            "project" => {
                let o = ProjectionOptions { pinned, model_id: text("modelId").unwrap_or_default(), tokens: n("tokens"), summary: text("summary"), boundary: None, m: n("m"), step: n("step"), keep_tasks: n("keepTasks") };
                let r = project_provider_history(&history, &o);
                obj(vec![("messages", messages(r.view.messages)), ("tokens", number(r.view.tokens)), ("deduped", strings(&r.deduped)), ("masked", strings(&r.masked)), ("pruned", strings(&r.pruned)), ("upTo", number(r.view.up_to))])
            }
            "compact" => {
                let r = compact_projection(&history[1..], &pinned, "", n("tokens"), None);
                obj(vec![("messages", messages(r.messages)), ("upTo", number(r.up_to)), ("summary", Value::text(r.summary))])
            }
            "open" => Value::text(open_tool_output(&history, "a2", input.as_f64().unwrap()).unwrap()),
            "status" => Value::text(status_summary(input.as_str().unwrap())),
            "keep" => Value::Bool(must_keep(input.as_str().unwrap(), None)),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
    assert!(open_tool_output(&history, "nope", 0.0).is_err());
}
