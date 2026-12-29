//! update_drain.rs against the TypeScript: replays `fixtures/update_drain.jsonl`, which
//! packages/core/src/update-drain.identity.test.ts writes (with `KESHER_GOLDEN_WRITE=1`) and checks.

use std::cell::Cell;
use std::rc::Rc;

use kesher_core::json::Value;
use kesher_core::update_drain::*;

fn number(x: f64) -> Value {
    Value::number(x)
}

fn drain(steps: &[Value]) -> Value {
    let clock = Rc::new(Cell::new(0.0));
    let mut d = UpdateDrain::new({
        let clock = clock.clone();
        move || clock.get()
    });
    let mut last = String::new();
    let mut made = 0;
    let out = steps
        .iter()
        .map(|s| match s.get("op").and_then(Value::as_str).unwrap() {
            "at" => {
                clock.set(s.get("t").and_then(Value::as_f64).unwrap());
                Value::Null
            }
            "begin" => {
                d.begin();
                Value::Null
            }
            "end" => {
                d.end(s.get("keep") == Some(&Value::Bool(true)));
                Value::Null
            }
            "pending" => Value::Bool(d.pending()),
            "elapsed" => number(d.elapsed_ms()),
            "notice" => Value::Bool(d.take_long_notice()),
            "make" => {
                made += 1;
                last = format!("code-{made}-abcdefghijklmnopqrstuvwxyz0123456789")[..32].to_string();
                number(d.make_code_with(&last).len() as f64)
            }
            "use" => {
                let guess = match s.get("which").and_then(Value::as_str).unwrap() {
                    "last" => last.clone(),
                    "same" => "x".repeat(last.len()),
                    "drop" => last.get(1..).unwrap_or("").to_string(),
                    "empty" => String::new(),
                    _ => "שלום".to_string(),
                };
                Value::Bool(d.use_code(&guess))
            }
            other => panic!("unknown step {other}"),
        })
        .collect();
    Value::Arr(out)
}

#[test]
fn same_as_typescript() {
    let mut seen = 0;
    for (n, line) in include_str!("fixtures/update_drain.jsonl").lines().enumerate() {
        let case = Value::parse(line).expect("a JSON line");
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "consts" => Value::Obj(vec![
                ("notifyMs".into(), number(DRAIN_NOTIFY_MS)),
                ("installMs".into(), number(INSTALL_CODE_MS)),
                ("note".into(), Value::text(DRAIN_NOTE)),
            ]),
            "drain" => match input {
                Value::Arr(steps) => drain(steps),
                _ => panic!("steps"),
            },
            "free" => free_state_of(input),
            "waits" => update_waits_of(input.get("facts").unwrap(), input.get("now").and_then(Value::as_f64).unwrap()),
            "facts" => read_update_facts(input),
            "readWaits" => read_update_waits(input.get("readings").unwrap(), input.get("now").and_then(Value::as_f64).unwrap()),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "case {n}: {line}");
        seen += 1;
    }
    assert!(seen > 30, "the fixture was read");
}

#[test]
fn the_default_clock_runs() {
    let mut d = UpdateDrain::default();
    assert!(!d.pending());
    d.begin();
    assert!(d.pending());
    assert!(d.elapsed_ms() >= 0.0);
}
