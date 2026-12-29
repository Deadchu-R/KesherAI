//! Replays fixtures/autonomy_budget_tools.jsonl (written by packages/core/src/autonomy-budget-tools.identity.test.ts).

mod golden;

use kesher_core::autonomy_budget_tools::{budget_status, budget_text, fallback_model_list, pick_code_model, CandidateModel, TOOL_DESCRIPTION, TOOL_NAME};
use kesher_core::json::Value;

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn models(v: &Value) -> Vec<CandidateModel> {
    list(v, "models")
        .iter()
        .map(|m| {
            let text = |k| m.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
            let context = m.get("details").and_then(|d| d.get("contextLength").or_else(|| d.get("context_length"))).map(|c| match c {
                Value::Str(s) => s.parse().unwrap_or(f64::NAN),
                other => other.as_f64().unwrap_or(0.0),
            });
            CandidateModel { id: text("id"), name: text("name"), category: text("category"), location: text("location"), context }
        })
        .collect()
}

#[test]
fn replays_the_typescript() {
    for (line, case) in golden::cases("autonomy_budget_tools") {
        let input = case.get("in").expect("in");
        let out = match case.get("op").and_then(Value::as_str).unwrap() {
            "text" => Value::text(budget_text(input.as_f64().unwrap())),
            "tool" => {
                let Value::Arr(a) = input else { panic!("tool") };
                Value::Obj(vec![
                    ("name".into(), Value::text(TOOL_NAME)),
                    ("description".into(), Value::text(TOOL_DESCRIPTION)),
                    ("risk".into(), Value::text("read")),
                    ("result".into(), budget_status(a[0].as_f64().unwrap(), a[1].as_f64().unwrap())),
                ])
            }
            "fallback" => {
                let free: Vec<&str> = list(input, "free").iter().filter_map(Value::as_str).collect();
                let loaded = input.get("loaded").and_then(Value::as_str);
                Value::Arr(fallback_model_list(&models(input), loaded, &|id| free.contains(&id)).into_iter().map(Value::text).collect())
            }
            "pick" => {
                let all = models(input);
                pick_code_model(&all.iter().collect::<Vec<_>>()).map_or(Value::Null, |m| Value::text(&m.id))
            }
            other => panic!("unknown op {other}"),
        };
        assert_eq!(out.write(), case.get("out").unwrap().write(), "{line}");
    }
}
