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
            "toolRequestFor" | "modelTurnFor" => tool_request_for(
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
            name @ ("noteWritingSpeed" | "onModelSpeed") => {
                let seen = Arc::new(Mutex::new(Vec::new()));
                let sink = Arc::clone(&seen);
                let mut hooks = TurnHooks::default();
                if name == "onModelSpeed" {
                    let previous = Arc::clone(&seen);
                    hooks.on_model_speed(Some(Box::new(move |_, _, _| {
                        previous.lock().unwrap().push(Value::Str("previous".into()));
                    })));
                }
                let record = input.get("record") != Some(&Value::Bool(false));
                hooks.on_model_speed(record.then(|| Box::new(move |m: &str, t: u64, d: f64| {
                    sink.lock().unwrap().push(Value::Arr(vec![Value::Str(m.to_string()), Value::Num(t.to_string()), Value::number(d)]));
                }) as _));
                let chars = input.get("chars").and_then(Value::as_f64).unwrap_or_default() as u64;
                hooks.note_writing_speed(&text(input, "model").unwrap(), chars, input.get("ms").and_then(Value::as_f64).unwrap());
                let seen = seen.lock().unwrap().clone();
                Value::Arr(seen)
            }
            "onModelSettings" => {
                let seen = Arc::new(Mutex::new(Vec::new()));
                let mut hooks = TurnHooks::default();
                let previous = Arc::clone(&seen);
                hooks.on_model_settings(Some(Box::new(move |_| {
                    previous.lock().unwrap().push(Value::Str("previous".into()));
                    None
                })));
                let sink = Arc::clone(&seen);
                let record = input.get("record") == Some(&Value::Bool(true));
                hooks.on_model_settings(record.then(|| Box::new(move |file: &str| {
                    sink.lock().unwrap().push(Value::Str(file.into()));
                    None
                }) as _));
                let req = Value::parse(r#"{"messages":[],"tools":[]}"#).unwrap();
                tool_request_for(
                    &NoPresets, &hooks, &text(input, "provider").unwrap_or_default(),
                    &text(input, "model").unwrap(), Some("local"), &req, None, None, None,
                );
                let result = seen.lock().unwrap().clone();
                Value::Arr(result)
            }
            other => panic!("unknown function {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
    }
}
