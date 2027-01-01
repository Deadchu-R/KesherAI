//! CP9-c: the families' thinking levels and sampling presets are those of the TypeScript
//! (tools/identity/fixtures/model-presets.ts writes the fixture).

mod golden;

use kesher_core::json::Value;
use kesher_core::model_hosts::presets::{is_reasoning_model, thinking_levels, Presets};
use kesher_core::model_turn::TurnPresets;

fn answer(function: &str, i: &Value) -> Value {
    let text = |k: &str| i.get(k).and_then(Value::as_str);
    let flag = |k: &str| i.get(k) == Some(&Value::Bool(true));
    let name = text("name").unwrap();
    match function {
        "reasoning" => Value::Bool(is_reasoning_model(name)),
        "levels" => Value::Arr(thinking_levels(text("provider").unwrap(), name, text("location")).into_iter().map(Value::text).collect()),
        "sampling" => {
            let values = Presets.sampling_for(name, flag("agent"), flag("thinking"), i.get("settings"), i.get("persona"));
            // The order of the keys is compared too.
            Value::Str(Value::Obj(values).write())
        }
        other => panic!("{other}"),
    }
}

#[test]
fn answers_as_the_typescript() {
    for (_, case) in golden::cases("model-presets") {
        let function = case.get("fn").and_then(Value::as_str).unwrap();
        let input = case.get("in").unwrap();
        assert_eq!(Some(&answer(function, input)), case.get("out"), "{function} {}", input.write());
    }
}
