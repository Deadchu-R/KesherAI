//! model_turn: Rust gives the same result as model-turn.ts for every case in the fixture (the TypeScript writes it:
//! packages/core/src/model-turn.identity.test.ts).

mod golden;

use std::sync::{Arc, Mutex};

use kesher_core::json::Value;
use kesher_core::model_turn::{tool_request_for, NoPresets, TurnHooks, LOCAL_TURN_MAX_TOKENS};

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

#[test]
fn every_case_matches_the_typescript() {
    let cases = golden::cases("model_turn");
    assert!(cases.len() > 10);
    for (line, case) in cases {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match case.get("function").and_then(Value::as_str).expect("function") {
            "LOCAL_TURN_MAX_TOKENS" => Value::Num(LOCAL_TURN_MAX_TOKENS.to_string()),
            "toolRequestFor" => tool_request_for(
                &NoPresets,
                &TurnHooks::default(),
                &text(input, "provider").unwrap(),
                &text(input, "model").unwrap(),
                text(input, "location").as_deref(),
                input.get("req").expect("req"),
                input.get("params"),
                text(input, "slot").as_deref(),
                text(input, "level").as_deref(),
            ),
            "noteWritingSpeed" => {
                let seen = Arc::new(Mutex::new(Vec::new()));
                let sink = Arc::clone(&seen);
                let mut hooks = TurnHooks::default();
                hooks.on_model_speed(Some(Box::new(move |m, t, d| {
                    sink.lock().unwrap().push(Value::Arr(vec![Value::Str(m.to_string()), Value::Num(t.to_string()), Value::number(d)]));
                })));
                let chars = input.get("chars").and_then(Value::as_f64).unwrap() as u64;
                hooks.note_writing_speed(&text(input, "model").unwrap(), chars, input.get("ms").and_then(Value::as_f64).unwrap());
                let seen = seen.lock().unwrap().clone();
                Value::Arr(seen)
            }
            other => panic!("unknown function {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
    }
}
