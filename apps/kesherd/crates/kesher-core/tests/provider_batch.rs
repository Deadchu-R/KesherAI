//! K157: the batch and search payloads are written and read as the TypeScript does
//! (tools/identity/fixtures/provider-batch.ts writes the fixture).

mod golden;

use kesher_core::json::{Value, Wire};
use kesher_core::providers::batch::*;

/// The same members in any order.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Obj(x), Value::Obj(y)) => x.len() == y.len() && x.iter().all(|(k, v)| b.get(k).is_some_and(|w| same(v, w))),
        (Value::Arr(x), Value::Arr(y)) => x.len() == y.len() && x.iter().zip(y).all(|(v, w)| same(v, w)),
        _ => a == b,
    }
}

fn or_error(r: Result<Value, String>) -> Value {
    r.unwrap_or_else(|e| Value::Obj(vec![("error".to_string(), Value::Str(e))]))
}

fn answer(function: &str, i: &Value) -> Value {
    let text = |k: &str| i.get(k).and_then(Value::as_str).expect("text");
    let items = || i.get("items").and_then(Vec::<BatchRequest>::from_value).expect("items");
    match function {
        "errorWords" => Value::Str(error_words(text("text"))),
        "customId" => Value::Str(custom_id(text("id"))),
        "anthropicBody" => or_error(anthropic_submit_body(&items()).map(Value::Str)),
        "geminiBody" => or_error(gemini_submit_body(&items(), 1_700_000_000_000).map(|(model, body)| Value::Arr(vec![Value::Str(model), Value::Str(body)]))),
        "batchName" => or_error(gemini_batch_name(text("name")).map(Value::Str)),
        "anthropicResults" => parse_anthropic_results(text("text")).to_value(),
        "geminiBatch" => parse_gemini_batch(i.get("j").expect("j")).to_value(),
        "groundingBody" => Value::Str(grounding_body(text("query"))),
        "grounding" => parse_grounding(text("json")).to_value(),
        "groundingError" => Value::Str(grounding_error(i.get("status").and_then(Value::as_f64).unwrap() as u16, text("body"))),
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("provider-batch") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if !same(&got, case.get("out").expect("out")) {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(4).cloned().collect::<Vec<_>>().join("\n"));
}
