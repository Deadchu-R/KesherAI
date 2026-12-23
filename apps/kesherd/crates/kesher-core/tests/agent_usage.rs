//! agent/usage.rs against what the TypeScript does (tools/identity/fixtures/agent-usage.ts).

mod golden;

use kesher_core::agent::api::{AgentMessage, Event, ModelReply, ToolSpec};
use kesher_core::agent::usage::*;
use kesher_core::json::{Value, Wire};

#[test]
fn same_as_typescript() {
    let cases = golden::cases("agent-usage");
    let sent = Vec::<AgentMessage>::from_value(cases[0].1.get("in").unwrap()).unwrap();
    let specs = vec![ToolSpec {
        name: "a".into(),
        description: "d".repeat(100),
        input_schema: Value::parse(r#"{"type":"object"}"#).unwrap(),
        defer_loading: None,
    }];
    let mut meter = Meter::default();
    let mut watch = PrefixWatch::default();
    let strings = |v: Vec<String>| Value::Arr(v.into_iter().map(Value::Str).collect());
    for (line, case) in &cases {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let list = |v: &Value| match v {
            Value::Arr(a) => a.clone(),
            _ => panic!("not a list"),
        };
        let number = |v: &Value| v.as_f64().unwrap() as u64;
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "size" => Value::number(size_of(&sent) as f64),
            "record" => {
                let text = |key: &str| input.get(key).and_then(Value::as_str).unwrap();
                let reply = ModelReply::from_value(input.get("reply").unwrap()).unwrap();
                let call = Call {
                    model_id: text("modelId"),
                    role: text("role"),
                    own_model: text("modelId") == "m1",
                    timing: match input.get("timing") {
                        Some(Value::Arr(t)) => Some((number(&t[0]), number(&t[1]))),
                        _ => None,
                    },
                    prefix: input.get("prefix").filter(|p| **p != Value::Null).map(number),
                    window: 8000,
                    left_out_chars: number(input.get("left").unwrap()) as usize,
                };
                let members = meter.record(&call, &sent, &reply, &specs);
                Value::Obj(vec![("members".into(), Value::Obj(members)), ("ratio".into(), Value::number(meter.chars_per_token)), ("saved".into(), Value::number(meter.saved_tokens))])
            }
            "watch" => {
                let p = list(input);
                let blocks = [("system prompt", p[0].as_str().unwrap()), ("tools", p[1].as_str().unwrap())];
                Value::Arr(vec![strings(watch.check(&blocks)), Value::number(prefix_tokens(&blocks, 0.5) as f64)])
            }
            "pins" => strings(pinned_outputs(&Vec::<Event>::from_value(input).unwrap()).into_iter().collect()),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
    assert!(pin_output(&sent, "1", true).is_ok() && pin_output(&sent, "9", true).is_err());
}
