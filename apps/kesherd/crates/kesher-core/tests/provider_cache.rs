//! K155: the prompt cache is kept warm and rate limits are read as the TypeScript does
//! (tools/identity/fixtures/provider-cache.ts writes the fixture).

mod golden;

use kesher_core::json::Value;
use kesher_core::providers::cache::*;

fn keeper(steps: &[Value]) -> Value {
    let mut keeper = CacheKeeper::default();
    let mut timer: Option<(u64, u64)> = None;
    let mut sends: Vec<&str> = Vec::new();
    let out = steps.iter().map(|step| {
        let Value::Arr(step) = step else { panic!("step") };
        let now = (step[0].as_f64().unwrap() * 60_000.0) as u64;
        let mut mode = Value::Null;
        match step[1].as_str().unwrap() {
            "begin" => {
                mode = Value::text(keeper.begin("k", now).as_str());
                timer = None;
            }
            "end" => {
                if let Some((ticket, wait)) = keeper.end("k", step.get(2).and_then(Value::as_str) == Some("cached"), now) {
                    timer = Some((ticket, now + wait));
                }
            }
            "stop" => {
                keeper.stop(Some("k"));
                timer = None;
            }
            fire => {
                if let Some((ticket, _)) = timer.take() {
                    match keeper.due("k", ticket, now) {
                        Due::Send(_, mode) => {
                            sends.push(mode.as_str());
                            timer = keeper.sent("k", ticket, fire != "fire-fail", now).map(|wait| (ticket, now + wait));
                        }
                        Due::Wait(wait) => timer = Some((ticket, now + wait)),
                        Due::Stop => {}
                    }
                }
            }
        }
        let at = timer.map_or(Value::Null, |(_, at)| Value::number(at as f64));
        Value::Arr(vec![mode, Value::text(sends.join(",")), Value::Bool(keeper.waiting("k")), at])
    });
    Value::Arr(out.collect())
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("provider-cache") {
        let i = case.get("in").expect("in");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "limit" => Value::Bool(is_rate_limit_error(i.get("text").and_then(Value::as_str).unwrap())),
            "backoff" => Value::number(limit_backoff_ms(i.get("attempt").and_then(Value::as_f64).unwrap() as u32, i.get("random").and_then(Value::as_f64).unwrap()) as f64),
            "keeper" => {
                let Some(Value::Arr(steps)) = i.get("steps") else { panic!("steps") };
                keeper(steps)
            }
            other => panic!("unknown function {other}"),
        };
        if &got != case.get("out").expect("out") {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(4).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn one_request_at_a_time_for_a_key() {
    let mut line = KeyedLine::default();
    let (a, b, c) = (line.join("x"), line.join("x"), line.join("y"));
    assert!(line.is_turn("x", a) && !line.is_turn("x", b) && line.is_turn("y", c));
    line.leave("x", a);
    assert!(line.is_turn("x", b));
}
