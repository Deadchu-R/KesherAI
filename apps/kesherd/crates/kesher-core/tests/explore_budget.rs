//! CP7.4: the exploration budget gives what the TypeScript gives (tools/identity/fixtures/explore-budget.ts writes the
//! fixture; made-up data only).

mod golden;

use kesher_core::explore_budget as e;
use kesher_core::json::Value;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).expect("text")
}

fn list<S: AsRef<str>>(items: &[S]) -> Value {
    Value::Arr(items.iter().map(|s| Value::text(s.as_ref())).collect())
}

#[test]
fn the_budget_matches_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("explore-budget") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match text(&case, "fn") {
            "const" => Value::Arr(vec![Value::number(e::EXPLORE_STEPS.into()), list(&e::EXPLORE_TOOLS), Value::text(e::EXPLORE_NOTE), Value::text(e::ITEM_PLAN_HEADING)]),
            "note" => Value::Bool(e::is_run_note(input.as_str().expect("a path"))),
            "gate" => {
                let limit = input.get("limit").and_then(Value::as_f64).map_or(e::EXPLORE_STEPS, |n| n as u32);
                let mut budget = e::ExploreBudget::new(limit, e::is_run_note);
                let step = |call: &Value| {
                    if call.as_str() == Some("reset") {
                        budget.reset();
                        return Value::Null;
                    }
                    let call = e::GateCall { name: text(call, "name"), risk: text(call, "risk"), path: call.get("path").and_then(Value::as_str) };
                    let note = budget.gate(&call).map_or(Value::Null, Value::text);
                    Value::Arr(vec![note, Value::number(budget.used().into())])
                };
                Value::Arr(items(input.get("calls").expect("calls")).iter().map(step).collect())
            }
            "plan" => e::plan_from(input.as_str().expect("text")).map_or(Value::Null, |lines| list(&lines)),
            "with" => {
                let lines: Vec<String> = items(input.get("lines").expect("lines")).iter().map(|l| l.as_str().expect("a line").to_string()).collect();
                Value::Str(e::with_item_plan(text(input, "plan"), text(input, "item"), &lines))
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 50, "{checked}");
}
