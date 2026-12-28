//! MD2.5: the LM Studio context and the chat model's step aside do what the TypeScript does
//! (tools/identity/fixtures/engine-small.ts writes the fixture; made-up data only).

mod golden;

use std::cell::RefCell;

use kesher_core::engine_small as e;
use kesher_core::json::Value;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

struct Scripted<'a> {
    answers: &'a [Value],
    sent: RefCell<Vec<Value>>,
}

impl e::LmStudio for Scripted<'_> {
    fn send(&self, r: &e::Request) -> Result<(u16, String), String> {
        let at = self.sent.borrow().len();
        let headers = r.headers.iter().map(|(k, v)| Value::Arr(vec![Value::text(*k), Value::text(v.as_str())])).collect();
        let body = r.body.as_deref().map_or(Value::Null, Value::text);
        self.sent.borrow_mut().push(Value::Arr(vec![Value::text(r.method), Value::text(r.url.as_str()), Value::Arr(headers), body, Value::number(f64::from(r.timeout_ms))]));
        match &self.answers[at] {
            Value::Arr(a) => Ok((a[0].as_f64().expect("a status") as u16, a[1].as_str().expect("a body").to_string())),
            _ => Err("no answer".to_string()),
        }
    }
}

fn ensured(input: &Value) -> Value {
    let server = Scripted { answers: items(input.get("answers").expect("answers")), sent: RefCell::default() };
    let model = input.get("model").and_then(Value::as_str).expect("model");
    let want = input.get("want").and_then(Value::as_f64).expect("want");
    let result = e::ensure_lm_studio_context("http://localhost:1234/v1", model, want, input.get("key").and_then(Value::as_str), &server);
    let sent = Value::Arr(server.sent.into_inner());
    match result {
        Ok(context) => object(vec![("sent", sent), ("result", context.map_or(Value::Null, |c| c.to_value()))]),
        Err(error) => object(vec![("sent", sent), ("error", if error.starts_with("LM Studio could") { Value::Str(error) } else { Value::Null })]),
    }
}

struct Park {
    flags: Vec<bool>,
    calls: RefCell<Vec<Value>>,
}

impl e::ParkDeps for Park {
    fn running(&self) -> bool {
        self.flags[0]
    }
    fn busy(&self) -> bool {
        self.flags[1]
    }
    fn short(&self) -> bool {
        self.flags[2]
    }
    fn park(&self) -> Result<bool, String> {
        self.calls.borrow_mut().push(Value::text("park"));
        if self.flags[3] {
            Err("disk full".to_string())
        } else {
            Ok(true)
        }
    }
    fn stop(&self, reason: &str) -> Result<(), String> {
        self.calls.borrow_mut().push(Value::text(reason));
        if self.flags[4] {
            Err("still running".to_string())
        } else {
            Ok(())
        }
    }
}

#[test]
fn the_small_engine_helpers_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("engine-small") {
        let input = case.get("in").expect("in");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "root" => Value::text(e::lm_studio_root(input.as_str().expect("an address"))),
            "ensure" => ensured(input),
            "short" => {
                let cards: Vec<(f64, f64)> = items(input.get("cards").expect("cards")).iter().map(|c| (items(c)[0].as_f64().unwrap(), items(c)[1].as_f64().unwrap())).collect();
                Value::Bool(e::vram_short(&cards, input.get("min").and_then(Value::as_f64).unwrap_or(e::COMFY_FREE_GIB)))
            }
            "park" => {
                let park = Park { flags: items(input).iter().map(|f| *f == Value::Bool(true)).collect(), calls: RefCell::default() };
                let result = e::park_chat_for(&park);
                let calls = Value::Arr(park.calls.into_inner());
                match result {
                    Ok(stopped) => object(vec![("calls", calls), ("stopped", Value::Bool(stopped))]),
                    Err(error) => object(vec![("calls", calls), ("error", Value::Str(error))]),
                }
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 60, "{checked}");
}
